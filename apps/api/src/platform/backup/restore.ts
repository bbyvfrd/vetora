import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import type { Decrypter } from 'age-encryption'
import pg from 'pg'
import type { Logger } from 'pino'
import {
  MIGRATE_LOCK_KEY,
  migrate,
  migratePractice,
  PRACTICE_MIGRATIONS_FOLDER,
  takeMigrateLock,
} from '../db/migrator.js'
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
  /** Aborted when the operator stops the restore: what was begun is undone. */
  signal?: AbortSignal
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
  { url, log, signal }: RestoreOptions,
  { path, schema, rows, decrypter }: { path: string; schema: string; rows: Dump['rows']; decrypter: Decrypter },
) {
  signal?.throwIfAborted()
  await restoreFrom(path, { url, decrypter, signal })
  signal?.throwIfAborted()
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
  // A connection lost while nothing is asked of it fails the next query, which is where it is dealt with.
  client.on('error', () => undefined)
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

/** The schemas in which earlier restores of a practice put aside what it held, the newest first. */
async function asideOf(client: pg.Client, practiceId: string): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    "select nspname as name from pg_namespace where nspname like 'before\\_%\\_' || $1 order by nspname desc",
    [practiceId],
  )
  return rows.map(({ name }) => name)
}

/** With its milliseconds it is 62 characters long, and Postgres keeps 63. */
const newAside = (practiceId: string) =>
  `before_${new Date().toISOString().slice(0, -1).replace(/[-:.]/g, '')}_${practiceId}`

async function renameSchema(client: pg.Client, from: string, to: string): Promise<void> {
  await client.query(`alter schema ${pg.escapeIdentifier(from)} rename to ${pg.escapeIdentifier(to)}`)
}

async function hasSchema(client: pg.Client, name: string): Promise<boolean> {
  return (await client.query('select 1 from pg_namespace where nspname = $1', [name])).rowCount === 1
}

const setStatus = (client: pg.Client, practiceId: string, status: string) =>
  client.query('update control.practice set status = $2, updated_at = now() where id = $1', [practiceId, status])

export type PracticeRestored =
  | {
      status: 'restored'
      /** The schemas that hold what the practice was before this and earlier restores, the newest first. */
      putAside: string[]
      /** Members of the practice whose login is newer than the backup, by id: they have no staff member in it. */
      newerLogins: string[]
    }
  | { status: 'not-registered' }
  | { status: 'not-in-backup' }
  /** An earlier restore of it was cut off before it could undo itself: putBack() comes first. */
  | { status: 'interrupted' }
  | { status: 'lock-held' }

/**
 * Restore one practice to a backup under its own name, beside the others at work: switched off, its schema put aside
 * under another name, restored, counted, brought up to the code's migrations and grants, switched on. Whatever fails,
 * what was put aside comes back as it was, and the error is thrown.
 */
export async function restorePractice(
  options: RestoreOptions & { practice: string; settleMs?: number; practiceFolder?: string },
): Promise<PracticeRestored> {
  const { url, manifest, practice: slug, log, signal } = options
  const { settleMs = SETTLE_MS, practiceFolder = PRACTICE_MIGRATIONS_FOLDER } = options
  return withWorkplace(url, async (client, folder) => {
    const known = await practiceWithCode(client, slug)
    if (!known) return { status: 'not-registered' }
    const dump = manifest.practices.find(({ practiceId }) => practiceId === known.id)
    if (!dump) return { status: 'not-in-backup' }
    const decrypter = await fetchDumps(options, folder, [dump])
    if (!(await takeMigrateLock(client))) return { status: 'lock-held' }

    // Read again now that no other restore can change it.
    const { id, schema, role, status } = (await practiceWithCode(client, slug)) ?? known
    if (status === 'suspended' && (await asideOf(client, id)).length > 0) return { status: 'interrupted' }

    const aside = newAside(id)
    try {
      await setStatus(client, id, 'suspended')
      log.info({ practice: slug, settleMs }, 'practice switched off; waiting until every request has ended')
      await setTimeout(settleMs, undefined, { signal })
      if (await hasSchema(client, schema)) {
        await renameSchema(client, schema, aside)
        log.info({ practice: slug, schema: aside }, 'what the practice held is put aside')
      }
      await restoreDump(client, options, { path: join(folder, dump.file), schema, rows: dump.rows, decrypter })
      const run = await migratePractice(client, { slug, schema, role }, { practiceFolder, log })
      if (run.status === 'failed') throw rootCause(run.error)
      const newer = await client.query<{ id: string }>(
        `select m.user_id as id from control.member m where m.organization_id = $1
          and not exists (select from ${pg.escapeIdentifier(schema)}.staff_member s where s.id = m.user_id)`,
        [id],
      )
      signal?.throwIfAborted()
      await setStatus(client, id, 'active')
      const newerLogins = newer.rows.map((member) => member.id)
      return { status: 'restored', putAside: await asideOf(client, id), newerLogins }
    } catch (error) {
      // On a connection of its own: the one at hand may be what failed.
      await withWorkplace(url, async (fresh) => {
        if (await hasSchema(fresh, aside)) {
          await fresh.query(`drop schema if exists ${pg.escapeIdentifier(schema)} cascade`)
          await renameSchema(fresh, aside, schema)
        }
        await setStatus(fresh, id, status)
        log.info({ practice: slug, status }, 'the practice is as it was')
      }).catch((failure: unknown) => {
        log.error({ practice: slug, err: scrubError(failure) }, 'IT COULD NOT BE PUT BACK: run restore --put-back')
      })
      throw scrubError(error)
    }
  })
}

export type PutBack =
  | { status: 'put-back'; from: string | undefined; putAside: string[] }
  | { status: 'not-registered' }
  /** Nothing was put aside, and the practice has no schema either: only a backup can bring it back. */
  | { status: 'nothing-there' }
  | { status: 'lock-held' }

/**
 * Bring back what the last restore of a practice put aside, and put aside what is there now: after a restore that was cut
 * off before it could undo itself, or one that turned out to be a mistake. Nothing is dropped. Cut off before it put
 * anything aside, the practice is only switched on again.
 */
export async function putBack({
  url,
  practice: slug,
  settleMs = SETTLE_MS,
  log,
}: Pick<RestoreOptions, 'url' | 'log'> & { practice: string; settleMs?: number }): Promise<PutBack> {
  return withWorkplace(url, async (client) => {
    if (!(await takeMigrateLock(client))) return { status: 'lock-held' }
    const practice = await practiceWithCode(client, slug)
    if (!practice) return { status: 'not-registered' }
    const { id, schema, role } = practice
    const [last] = await asideOf(client, id)
    const present = await hasSchema(client, schema)
    if (!last && !present) return { status: 'nothing-there' }
    if (last) {
      if (practice.status !== 'suspended') {
        await setStatus(client, id, 'suspended')
        await setTimeout(settleMs)
      }
      // Both names change or neither does.
      await client.query('begin')
      if (present) await renameSchema(client, schema, newAside(id))
      await renameSchema(client, last, schema)
      await client.query('commit')
      // A deploy may have passed it by meanwhile.
      const run = await migratePractice(
        client,
        { slug, schema, role },
        { practiceFolder: PRACTICE_MIGRATIONS_FOLDER, log },
      )
      if (run.status === 'failed') throw rootCause(run.error)
    }
    await setStatus(client, id, 'active')
    return { status: 'put-back', from: last, putAside: await asideOf(client, id) }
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
  const { foundation, roles, practices } = manifest
  return withWorkplace(url, async (client, folder) => {
    const schemas = ['ext', 'control', ...practices.map(({ schema }) => schema)]
    if (!(await takeMigrateLock(client))) return { status: 'lock-held' }
    const found = await client.query('select 1 from pg_namespace where nspname = any($1)', [schemas])
    if (found.rowCount) return { status: 'not-empty' }
    const decrypter = await fetchDumps(options, folder, [foundation, ...practices])
    /** Schemas this makes besides those of the backup. */
    const begun: string[] = []
    try {
      for (const role of roles) await ensureRole(client, role)
      const all = [{ ...foundation, schema: 'control' }, ...practices]
      for (const { file, schema, rows } of all) {
        await restoreDump(client, options, { path: join(folder, file), schema, rows, decrypter })
      }
      // A practice that was being provisioned is in the registry and in no dump: provision-practice, run again, fills it.
      const unfinished = await client.query<{ schema: string }>(
        "select schema_name as schema from control.practice where status = 'provisioning'",
      )
      for (const { schema } of unfinished.rows) {
        begun.push(schema)
        await client.query(`create schema ${pg.escapeIdentifier(schema)}`)
      }
      // A session signed out or taken away since the backup would be alive again: everyone signs in anew.
      await client.query('delete from control.session')
      await client.query('select pg_advisory_unlock($1)', [MIGRATE_LOCK_KEY])
      const run = await migrate({ url, log })
      if (run.status === 'failed') throw rootCause(run.error)
      if (run.status === 'lock-held') log.warn('somebody else migrates: run migrate once more when that has ended')
      return { status: 'restored', practices: practices.length }
    } catch (error) {
      await withWorkplace(url, async (fresh) => {
        for (const schema of [...schemas, ...begun]) {
          await fresh.query(`drop schema if exists ${pg.escapeIdentifier(schema)} cascade`)
        }
      })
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
