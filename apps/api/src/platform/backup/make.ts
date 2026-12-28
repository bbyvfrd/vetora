import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import type { Logger } from 'pino'
import type { BackupConfig, BucketConfig } from '../config.js'
import { MIGRATE_LOCK_KEY, takeMigrateLock } from '../db/migrator.js'
import { MIGRATIONS_TABLE } from '../db/table-classes.js'
import { expectedAt, reportError } from '../reports.js'
import { dumpInto, encrypterTo } from './dump.js'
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
  | {
      status: 'made'
      name: string
      practices: number
      /** Schemas of the practices that could not be dumped: this backup lacks them. */
      unreadable: string[]
      bytes: number
      files: number
    }
  /** Another process makes one, or a migration, a new clinic or a restore is under way. */
  | { status: 'busy' }
  /** Every destination has one of that moment, which stays as it is: names go by the minute. */
  | { status: 'there-already' }
  /** The database has no clinic: a new one, or one that lost them. Nothing is stored, so nothing looks like a backup. */
  | { status: 'no-practices' }

/**
 * The destinations that lack the backup of that moment, by name. One that does not answer is reported and left out: the
 * others get theirs meanwhile, and it is asked again at the next look.
 */
export async function lacking(config: BackupConfig, at: Date, log: Logger): Promise<string[]> {
  const looks = config.destinations.map(async (destination) => {
    const vault = openVault(destination)
    try {
      return (await vault.manifest(backupName(at))) ? [] : [vault.name]
    } catch (error) {
      reportError('a backup destination does not answer', error, { destination: vault.name }, log)
      return []
    }
  })
  return (await Promise.all(looks)).flat()
}

export async function makeBackup(options: MakeOptions): Promise<Made> {
  const client = new pg.Client({
    connectionString: options.config.DATABASE_URL_BACKUP,
    application_name: 'vetora-backup',
  })
  await client.connect()
  // A connection lost between two queries fails the next one, which says so.
  client.on('error', () => undefined)
  try {
    const { rows } = await client.query<{ locked: boolean }>('select pg_try_advisory_lock($1) as locked', [
      BACKUP_LOCK_KEY,
    ])
    // Shared until the dumps are done: a table rewritten under a snapshot looks empty to it, to the count as well.
    if (!rows[0]?.locked || !(await takeMigrateLock(client, 'shared'))) return { status: 'busy' }
    if ((await practicesOf(client)).length === 0) return { status: 'no-practices' }
    return await expectedAt('nightly-backup', DUE_CRONTAB, () => make(client, options))
  } finally {
    await client.end()
  }
}

type Registered = { id: string; slug: string; schema: string; role: string }

/** The practices a backup is made of. One still being provisioned has nothing in it, and may lack its grants. */
async function practicesOf(client: pg.Client): Promise<Registered[]> {
  const registry = await client.query<{ found: string | null }>("select to_regclass('control.practice') as found")
  if (!registry.rows[0]?.found) return []
  const { rows } = await client.query<Registered>(
    `select id, slug, schema_name as schema, role_name as role
       from control.practice where status <> 'provisioning' order by created_at, id`,
  )
  return rows
}

async function make(client: pg.Client, { config, files, at, version, log }: MakeOptions): Promise<Made> {
  const name = backupName(at)
  const vaults = config.destinations.map(openVault)
  const folder = await mkdtemp(join(tmpdir(), 'vetora-backup-'))
  try {
    const { unreadable, ...dumped } = await dumpAll(client, config, folder, log)
    await client.query('select pg_advisory_unlock_shared($1)', [MIGRATE_LOCK_KEY])
    const manifest: Manifest = { takenAt: new Date().toISOString(), version, ...dumped }
    // The month's is the first that has every practice.
    const names = unreadable.length > 0 ? [name] : [name, monthlyName(at)]
    const failures: unknown[] = []
    let copied = 0
    let stored = 0
    for (const vault of vaults) {
      // One that fails keeps none of the others from theirs: that is what the second is for.
      try {
        if (await store(vault, folder, names, manifest, log)) stored += 1
        copied += await copyFiles(openVault(files), vault, config.BACKUP_RECIPIENT, log)
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > 1) throw new AggregateError(failures, 'no destination took the backup')
    if (failures.length > 0) throw failures[0]
    if (stored === 0) return { status: 'there-already' }
    const dumps = [manifest.foundation, ...manifest.practices]
    const bytes = dumps.reduce((sum, dump) => sum + dump.bytes, 0)
    return { status: 'made', name, practices: manifest.practices.length, unreadable, bytes, files: copied }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/** Store the dumps under each name the vault has no backup of, the manifest last; whether the first was. */
async function store(vault: Vault, folder: string, names: string[], manifest: Manifest, log: Logger): Promise<boolean> {
  let stored = false
  for (const name of names) {
    // What is there stays: another dump under the same name would not be its manifest's.
    if (await vault.manifest(name)) continue
    for (const { file, sha256 } of [manifest.foundation, ...manifest.practices]) {
      await vault.storeFile(`${name}/${file}`, join(folder, file), sha256)
    }
    const written = new TextEncoder().encode(JSON.stringify(manifest, null, 2))
    await vault.storeBytes(manifestKey(name), written, 'application/json')
    log.info({ destination: vault.name, backup: name }, 'backup stored')
    // The month's alone is not the backup that was asked for.
    stored ||= name === names[0]
  }
  return stored
}

/**
 * Dump the foundation and every practice into the folder, all as one snapshot sees them, and count their rows. A practice
 * that cannot be read, such as one whose restore was cut off, is reported and left out: the others get their backup.
 */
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
  const practices: PracticeDump[] = []
  const unreadable: string[] = []
  let last: unknown
  for (const { id: practiceId, slug, schema, role } of await practicesOf(client)) {
    await client.query('savepoint practice')
    try {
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
    } catch (error) {
      last = error
      await client.query('rollback to savepoint practice')
      reportError('a practice is not in the backup', error, { schema }, log)
      unreadable.push(schema)
    }
  }
  // Not one of them: what is wrong is not a practice, and nothing is to look like a backup.
  if (practices.length === 0) throw last
  const roles = await client.query<{ role: string }>('select role_name as role from control.practice order by role')
  await client.query('commit')
  return { foundation, roles: roles.rows.map(({ role }) => role), practices, unreadable }
}

/** Files that fail one after the other before the storage, not the files, is taken to be what is wrong. */
const GIVE_UP_AFTER = 10

/**
 * Copy to a destination the files it lacks, encrypted, under the keys they have. The backup counts without them: what
 * could not be copied is reported, and is still missing, so copied, the next night.
 */
async function copyFiles(from: Vault, to: Vault, recipient: string, log: Logger): Promise<number> {
  let copied = 0
  let failed = 0
  let inARow = 0
  let last: unknown
  try {
    const there = new Set(await to.keys(FILES))
    for (const key of await from.keys('')) {
      if (there.has(`${FILES}${key}`)) continue
      try {
        const { bytes, type } = await from.readBytes(key)
        await to.storeCopy(`${FILES}${key}`, new Uint8Array(await encrypterTo(recipient).encrypt(bytes)), type)
        copied += 1
        inARow = 0
      } catch (error) {
        last = error
        failed += 1
        inARow += 1
        if (inARow === GIVE_UP_AFTER) break
      }
    }
  } catch (error) {
    last = error
  }
  if (last)
    reportError('files could not be copied into the backup', last, { destination: to.name, copied, failed }, log)
  return copied
}
