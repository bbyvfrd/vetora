import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Encrypter } from 'age-encryption'
import pg from 'pg'
import type { Logger } from 'pino'
import type { BackupConfig, BucketConfig } from '../config.js'
import { MIGRATE_LOCK_KEY } from '../db/migrator.js'
import { MIGRATIONS_TABLE } from '../db/table-classes.js'
import { expectedAt, reportError } from '../reports.js'
import { dumpInto } from './dump.js'
import {
  BACKUP_LOCK_KEY,
  backupName,
  DUE_CRONTAB,
  type Dump,
  FILES,
  type Manifest,
  manifestKey,
  monthlyName,
  type PracticeDump,
} from './manifest.js'
import { rowsOf } from './rows.js'
import { openVault, type Vault } from './vault.js'

/**
 * Makes one backup (ADR 0023): every dump from one snapshot, into each destination that has not got it, the manifest
 * after them, then the files the destination lacks. Reads the database as vetora_backup.
 */

/** The extensions `ext` holds, which `pg_dump --schema` leaves out unless they are named. */
const EXTENSIONS = ['btree_gist', 'pg_trgm', 'unaccent']

export type MakeOptions = {
  config: BackupConfig
  /** The bucket of patients' files and issued documents. */
  files: BucketConfig
  /** The night the backup is for, or this moment; its name follows from it. */
  at: Date
  /** The API's version, for the manifest. */
  version: string
  log: Logger
}

export type Made =
  | { status: 'made'; name: string; practices: number; bytes: number; files: number }
  /** Another process makes one, or a migration or a restore is under way. */
  | { status: 'busy' }

/** Whether every destination has the backup of that moment. */
export async function isMade(config: BackupConfig, at: Date): Promise<boolean> {
  const manifests = await Promise.all(
    config.destinations.map((destination) => openVault(destination).manifest(backupName(at))),
  )
  return manifests.every((manifest) => manifest !== undefined)
}

export async function makeBackup(options: MakeOptions): Promise<Made> {
  const client = new pg.Client({
    connectionString: options.config.DATABASE_URL_BACKUP,
    application_name: 'vetora-backup',
  })
  await client.connect()
  try {
    if (!(await isFree(client))) return { status: 'busy' }
    return await expectedAt('nightly-backup', DUE_CRONTAB, () => make(client, options))
  } finally {
    await client.end()
  }
}

/** Take the backups' lock, which the connection holds to its end, and see that no migration or restore is under way. */
async function isFree(client: pg.Client): Promise<boolean> {
  const { rows } = await client.query<{ free: boolean }>(
    `select pg_try_advisory_lock($1) and pg_try_advisory_lock_shared($2) as free`,
    [BACKUP_LOCK_KEY, MIGRATE_LOCK_KEY],
  )
  // Only looked at: a deploy during a backup goes ahead, and a dump it disturbs fails and is made again.
  if (rows[0]?.free) await client.query('select pg_advisory_unlock_shared($1)', [MIGRATE_LOCK_KEY])
  return rows[0]?.free ?? false
}

async function make(client: pg.Client, { config, files, at, version, log }: MakeOptions): Promise<Made> {
  const name = backupName(at)
  const vaults = config.destinations.map(openVault)
  const folder = await mkdtemp(join(tmpdir(), 'vetora-backup-'))
  try {
    const { foundation, practices } = await dumpAll(client, config, folder, log)
    const manifest: Manifest = { takenAt: new Date().toISOString(), version, foundation, practices }
    for (const vault of vaults) {
      // A destination that has it keeps it: another dump under the same name would not be its manifest's.
      for (const place of [name, monthlyName(at)]) {
        if (await vault.manifest(place)) continue
        for (const { file, sha256 } of [foundation, ...practices]) {
          await vault.storeFile(`${place}/${file}`, join(folder, file), sha256)
        }
        await vault.storeBytes(
          manifestKey(place),
          new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
          'application/json',
        )
        log.info({ destination: vault.name, backup: place }, 'backup stored')
      }
    }
    const copied = await copyFiles(openVault(files), vaults, config.BACKUP_RECIPIENT, log)
    const bytes = [foundation, ...practices].reduce((sum, dump) => sum + dump.bytes, 0)
    return { status: 'made', name, practices: practices.length, bytes, files: copied }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/** Dump the foundation and every practice into the folder, all as one snapshot sees them, and count their rows. */
async function dumpAll(client: pg.Client, config: BackupConfig, folder: string, log: Logger) {
  await client.query('begin isolation level repeatable read read only')
  const exported = await client.query<{ snapshot: string }>('select pg_export_snapshot() as snapshot')
  const snapshot = exported.rows[0]?.snapshot ?? ''
  const dump = async (file: string, schema: string, what: string[]): Promise<Dump> => {
    const started = performance.now()
    const rows = await rowsOf(client, schema)
    const source = { url: config.DATABASE_URL_BACKUP, snapshot, what, recipient: config.BACKUP_RECIPIENT }
    const { bytes, sha256 } = await dumpInto(join(folder, file), source)
    log.info({ schema, bytes, durationMs: Math.round(performance.now() - started) }, 'dumped')
    return { file, bytes, sha256, rows }
  }

  const foundation = await dump('foundation.age', 'control', [
    '--schema=ext',
    '--schema=control',
    ...EXTENSIONS.map((extension) => `--extension=${extension}`),
  ])
  const registered = await client.query<{ id: string; slug: string; schema: string; role: string }>(
    `select id, slug, schema_name as schema, role_name as role
       from control.practice where status <> 'provisioning' order by created_at, id`,
  )
  const practices: PracticeDump[] = []
  for (const { id: practiceId, slug, schema, role } of registered.rows) {
    const newest = await client.query<{ name: string }>(
      `select name from ${pg.escapeIdentifier(schema)}.${MIGRATIONS_TABLE} order by id desc limit 1`,
    )
    practices.push({
      practiceId,
      slug,
      schema,
      role,
      migration: newest.rows[0]?.name ?? '',
      // Quoted: pg_dump reads a bare name as a pattern.
      ...(await dump(`${schema}.age`, schema, [`--schema=${pg.escapeIdentifier(schema)}`])),
    })
  }
  await client.query('commit')
  return { foundation, practices }
}

/**
 * Copy to each destination the files it lacks, encrypted, under the keys they have. The backup counts without them: what
 * could not be copied is reported, and is still missing, so copied, the next night.
 */
async function copyFiles(from: Vault, vaults: Vault[], recipient: string, log: Logger): Promise<number> {
  let copied = 0
  try {
    const keys = await from.keys('')
    for (const vault of vaults) {
      const there = new Set(await vault.keys(FILES))
      for (const key of keys.filter((key) => !there.has(`${FILES}${key}`))) {
        const { bytes, type } = await from.readBytes(key)
        const encrypter = new Encrypter()
        encrypter.addRecipient(recipient)
        await vault.storeCopy(`${FILES}${key}`, new Uint8Array(await encrypter.encrypt(bytes)), type)
        copied += 1
      }
    }
  } catch (error) {
    reportError('files could not be copied into the backup', error, { copied }, log)
  }
  return copied
}
