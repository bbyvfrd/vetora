import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Decrypter } from 'age-encryption'
import pg from 'pg'
import type { Logger } from 'pino'
import { MIGRATE_LOCK_KEY, migrate, migratePractice, PRACTICE_MIGRATIONS_FOLDER } from '../db/migrator.js'
import { ensureRole } from '../db/provisioning.js'
import { rootCause, scrubError } from '../log.js'
import { opens, restoreFrom, withIdentity } from './dump.js'
import { DAILY, type Dump, FILES, type Manifest, MONTHLY, manifestKey } from './manifest.js'
import { rowsOf } from './rows.js'
import type { Vault } from './vault.js'

/**
 * Brings back one practice, or everything, from a backup (ADR 0023), as vetora_migrator. Whatever is restored is held to
 * the rows the manifest counted, and a dump is fetched, checked and opened to its end before anything is touched.
 */

/** Longer than a request takes and than the API keeps a practice's registry row (practice-registry.ts). */
const SETTLE_MS = 35_000

/** What was restored is not what the backup held. */
export class RowsDiffer extends Error {}

/** The names of the backups a vault holds, the newest first, those kept for a year after those of the last days. */
export async function backupsIn(vault: Vault): Promise<string[]> {
  const suffix = manifestKey('')
  const names = async (prefix: string) =>
    (await vault.keys(prefix))
      .filter((key) => key.endsWith(suffix))
      .map((key) => key.slice(0, -suffix.length))
      .sort()
      .reverse()
  return [...(await names(DAILY)), ...(await names(MONTHLY))]
}

export type BackupSource = {
  vault: Vault
  /** The backup's name, `daily/2026-12-26T2200Z`. */
  name: string
  manifest: Manifest
  /** The operator's private key. */
  identity: string
}

type RestoreOptions = BackupSource & {
  /** DATABASE_URL_MIGRATOR: vetora_migrator on a direct connection. */
  url: string
  log: Logger
}

/** Fetch dumps to the disk, still encrypted, and see that the key opens each of them to its end. */
async function fetchDumps({ vault, name, identity, log }: RestoreOptions, folder: string, dumps: Dump[]) {
  const decrypter = withIdentity(identity)
  for (const { file, sha256 } of dumps) {
    await vault.bringFile(`${name}/${file}`, join(folder, file), sha256)
    await opens(join(folder, file), decrypter)
    log.info({ file }, 'dump fetched and opened')
  }
  return decrypter
}

/** Restore one dump, and hold its schema to the rows the backup counted. */
async function restoreDump(
  client: pg.Client,
  { url, log }: RestoreOptions,
  { path, schema, rows, decrypter }: { path: string; schema: string; rows: Dump['rows']; decrypter: Decrypter },
) {
  await restoreFrom(path, { url, decrypter })
  const restored = await rowsOf(client, schema)
  const tables = new Set([...Object.keys(rows), ...Object.keys(restored)])
  const differing = [...tables].filter((table) => rows[table] !== restored[table])
  if (differing.length > 0) throw new RowsDiffer(`${schema}: other rows than the backup in ${differing.join(', ')}`)
  log.info(
    { schema, tables: tables.size, rows: Object.values(rows).reduce((a, b) => a + b, 0) },
    'restored and counted',
  )
}

/** Run `work` with a connection as the migrator and an empty folder, both gone afterwards. */
async function withWorkplace<T>(url: string, work: (client: pg.Client, folder: string) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url, application_name: 'vetora-restore' })
  await client.connect()
  const folder = await mkdtemp(join(tmpdir(), 'vetora-restore-'))
  try {
    return await work(client, folder)
  } finally {
    await rm(folder, { recursive: true, force: true })
    await client.end()
  }
}

async function practiceWithCode(client: pg.Client, slug: string) {
  const { rows } = await client.query<{ id: string; schema: string; role: string; status: string }>(
    'select id, schema_name as schema, role_name as role, status from control.practice where slug = $1',
    [slug],
  )
  return rows[0]
}

/** The lock migrate and provision-practice take too, so that none of them meets a restore half way. */
async function lock(client: pg.Client): Promise<boolean> {
  const { rows } = await client.query<{ locked: boolean }>('select pg_try_advisory_lock($1) as locked', [
    MIGRATE_LOCK_KEY,
  ])
  return rows[0]?.locked ?? false
}

export type PracticeRestored =
  | {
      status: 'restored'
      /** The schema that holds what the practice was before, when it had any. */
      putAside: string | undefined
      /** Members of the practice whose login is newer than the backup, by id: they have no staff member in it. */
      newerLogins: string[]
    }
  | { status: 'not-registered' }
  | { status: 'not-in-backup' }
  | { status: 'lock-held' }

/**
 * Restore one practice to a backup under its own name, beside the others at work: switched off, its schema put aside
 * under another name, restored, counted, brought up to the code's migrations and grants, switched on. Whatever fails,
 * what was put aside comes back as it was, and the error is thrown.
 */
export async function restorePractice(
  options: RestoreOptions & { practice: string; settleMs?: number; practiceFolder?: string },
): Promise<PracticeRestored> {
  const { url, manifest, practice: slug, log } = options
  const { settleMs = SETTLE_MS, practiceFolder = PRACTICE_MIGRATIONS_FOLDER } = options
  return withWorkplace(url, async (client, folder) => {
    const practice = await practiceWithCode(client, slug)
    if (!practice) return { status: 'not-registered' }
    const dump = manifest.practices.find(({ practiceId }) => practiceId === practice.id)
    if (!dump) return { status: 'not-in-backup' }
    const decrypter = await fetchDumps(options, folder, [dump])
    if (!(await lock(client))) return { status: 'lock-held' }

    const { id, schema } = practice
    const schemaId = pg.escapeIdentifier(schema)
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '')
    const aside = `before_${stamp}_${id}`
    const setStatus = (status: string) =>
      client.query('update control.practice set status = $2, updated_at = now() where id = $1', [id, status])

    await setStatus('suspended')
    log.info({ practice: slug, settleMs }, 'practice switched off; waiting until every request has ended')
    let putAside = false
    /** Whether the name is free of what the practice held, so that whatever has it now came from the backup. */
    let vacated = false
    try {
      await new Promise((resolve) => setTimeout(resolve, settleMs))
      const present = await client.query('select 1 from pg_namespace where nspname = $1', [schema])
      if (present.rowCount) {
        await client.query(`alter schema ${schemaId} rename to ${pg.escapeIdentifier(aside)}`)
        putAside = true
        log.info({ practice: slug, schema: aside }, 'what the practice held is put aside')
      }
      vacated = true
      await restoreDump(client, options, { path: join(folder, dump.file), schema, rows: dump.rows, decrypter })
      const run = await migratePractice(client, { slug, schema, role: practice.role }, { practiceFolder, log })
      if (run.status === 'failed') throw rootCause(run.error)
      const newer = await client.query<{ id: string }>(
        `select m.user_id as id from control.member m where m.organization_id = $1
          and not exists (select from ${schemaId}.staff_member s where s.id = m.user_id)`,
        [id],
      )
      await setStatus('active')
      return {
        status: 'restored',
        putAside: putAside ? aside : undefined,
        newerLogins: newer.rows.map((member) => member.id),
      }
    } catch (error) {
      if (vacated) await client.query(`drop schema if exists ${schemaId} cascade`)
      if (putAside) await client.query(`alter schema ${pg.escapeIdentifier(aside)} rename to ${schemaId}`)
      await setStatus(practice.status)
      log.info({ practice: slug, status: practice.status }, 'the practice is as it was')
      throw scrubError(error)
    }
  })
}

export type EverythingRestored =
  | { status: 'restored'; practices: number }
  /** The database holds something already: nothing was touched. */
  | { status: 'not-empty' }
  | { status: 'lock-held' }

/**
 * Restore a whole backup into a database that has the three base roles (infra/digitalocean.sh, roles) and nothing else,
 * making the role of each practice, and bring it up to the code's migrations. Whatever fails, the database is empty again.
 */
export async function restoreEverything(options: RestoreOptions): Promise<EverythingRestored> {
  const { url, manifest, log } = options
  const { foundation, practices } = manifest
  return withWorkplace(url, async (client, folder) => {
    const schemas = ['ext', 'control', ...practices.map(({ schema }) => schema)]
    if (!(await lock(client))) return { status: 'lock-held' }
    const found = await client.query('select 1 from pg_namespace where nspname = any($1)', [schemas])
    if (found.rowCount) return { status: 'not-empty' }
    const decrypter = await fetchDumps(options, folder, [foundation, ...practices])
    try {
      for (const { role } of practices) await ensureRole(client, role)
      const all = [{ ...foundation, schema: 'control' }, ...practices]
      for (const { file, schema, rows } of all) {
        await restoreDump(client, options, { path: join(folder, file), schema, rows, decrypter })
      }
      // A session signed out or taken away since the backup would be alive again: everyone signs in anew.
      await client.query('delete from control.session')
      await client.query('select pg_advisory_unlock($1)', [MIGRATE_LOCK_KEY])
      const run = await migrate({ url, log })
      if (run.status === 'failed') throw rootCause(run.error)
      if (run.status !== 'applied') throw new Error(`the migrations did not run: ${run.status}`)
      return { status: 'restored', practices: practices.length }
    } catch (error) {
      for (const schema of schemas) await client.query(`drop schema if exists ${pg.escapeIdentifier(schema)} cascade`)
      log.info('the database is empty again')
      throw scrubError(error)
    }
  })
}

export type FilesRestored = { status: 'restored'; files: number } | { status: 'not-registered' }

/** Put the files a bucket lacks back from the backup, of one practice or of all. */
export async function restoreFiles({
  vault,
  identity,
  files,
  url,
  practice: slug,
}: Pick<BackupSource, 'vault' | 'identity'> & {
  files: Vault
  url: string
  practice?: string
}): Promise<FilesRestored> {
  const decrypter = withIdentity(identity)
  const practice = slug ? await withWorkplace(url, (client) => practiceWithCode(client, slug)) : undefined
  if (slug && !practice) return { status: 'not-registered' }
  const prefix = practice ? `${practice.id}/` : ''
  const there = new Set(await files.keys(prefix))
  const kept = (await vault.keys(`${FILES}${prefix}`)).map((key) => key.slice(FILES.length))
  const missing = kept.filter((key) => !there.has(key))
  for (const key of missing) {
    const { bytes, type } = await vault.readBytes(`${FILES}${key}`)
    await files.storeBytes(key, new Uint8Array(await decrypter.decrypt(bytes)), type)
  }
  return { status: 'restored', files: missing.length }
}
