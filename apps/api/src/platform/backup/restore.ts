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

type Practice = { id: string; slug: string; schema: string; role: string; status: string }

async function practiceWithCode(client: pg.Client, slug: string): Promise<Practice | undefined> {
  const { rows } = await client.query<Practice>(
    'select id, slug, schema_name as schema, role_name as role, status from control.practice where slug = $1',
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

async function inTransaction(client: pg.Client, work: () => Promise<void>): Promise<void> {
  await client.query('begin')
  try {
    await work()
    await client.query('commit')
  } catch (error) {
    await client.query('rollback')
    throw error
  }
}

/** What changes a practice's schemas under it, for as long as it has not ended. */
type Undertaking = 'restore' | 'put-back'

/**
 * The mark of an undertaking that has not ended: a comment on the schema that held the practice when it began, which
 * goes with it when it is renamed. It says what is to be put back, whoever was cut off, and the status to put back with it.
 */
async function begin(client: pg.Client, { id, schema, status }: Practice, undertaking: Undertaking): Promise<void> {
  await inTransaction(client, async () => {
    // A practice whose schema is gone altogether has an empty one put aside, to carry the mark.
    await client.query(`create schema if not exists ${pg.escapeIdentifier(schema)}`)
    const mark = pg.escapeLiteral(`vetora:${undertaking}:${status}`)
    await client.query(`comment on schema ${pg.escapeIdentifier(schema)} is ${mark}`)
    await setStatus(client, id, 'suspended')
  })
}

async function unmark(client: pg.Client, schema: string): Promise<void> {
  await client.query(`comment on schema ${pg.escapeIdentifier(schema)} is null`)
}

/**
 * End what was begun on a schema that is kept: its mark goes. An empty one goes with it: begin() made it, in the place
 * of one that was gone.
 */
async function settle(client: pg.Client, schema: string): Promise<void> {
  const { rows } = await client.query<{ empty: boolean }>(
    `select not exists (
       select from pg_depend where refclassid = 'pg_namespace'::regclass and refobjid = to_regnamespace($1)
     ) as empty`,
    [pg.escapeIdentifier(schema)],
  )
  if (rows[0]?.empty) await client.query(`drop schema ${pg.escapeIdentifier(schema)}`)
  else await unmark(client, schema)
}

/** The mark on one of a practice's schemas, when something was begun and has not ended. */
async function markOf(client: pg.Client, { id, schema }: Practice) {
  const { rows } = await client.query<{ name: string; mark: string }>(
    `select nspname as name, obj_description(oid, 'pg_namespace') as mark from pg_namespace
      where nspname = any($1) and obj_description(oid, 'pg_namespace') like 'vetora:%'
      order by nspname = $2`,
    // What is put aside first: a backup made after a restore was cut off holds that one's mark.
    [[schema, ...(await asideOf(client, id))], schema],
  )
  const [marked] = rows
  if (!marked) return undefined
  const [, undertaking, status] = marked.mark.split(':') as [string, Undertaking, string]
  return { schema: marked.name, undertaking, status }
}

/** Put a practice back to where it was when something was begun that did not end; false when nothing was. */
async function undo(client: pg.Client, practice: Practice): Promise<boolean> {
  const marked = await markOf(client, practice)
  if (!marked) return false
  const { id, schema } = practice
  await inTransaction(client, async () => {
    if (marked.schema !== schema) {
      if (await hasSchema(client, schema)) {
        // What a restore put there is still in the backup; what a put-back did is nowhere else.
        if (marked.undertaking === 'restore') await client.query(`drop schema ${pg.escapeIdentifier(schema)} cascade`)
        else await renameSchema(client, schema, newAside(id))
      }
      await renameSchema(client, marked.schema, schema)
    }
    await settle(client, schema)
    await setStatus(client, id, marked.status)
  })
  return true
}

/** Undo what `error` cut short, on a connection of its own: the one at hand may be what failed. */
async function undoAfter(
  error: unknown,
  practice: Practice,
  { url, log }: Pick<RestoreOptions, 'url' | 'log'>,
): Promise<never> {
  await withWorkplace(url, async (client) => {
    await undo(client, practice)
    log.info({ practice: practice.slug }, 'the practice is as it was')
  }).catch((failure: unknown) => {
    const err = scrubError(failure)
    log.error({ practice: practice.slug, err }, 'IT COULD NOT BE PUT BACK: run restore --put-back')
  })
  throw scrubError(error)
}

export type PracticeRestored =
  | {
      status: 'restored'
      /** False when it was switched off before this too: it stays so. */
      atWork: boolean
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
 * under another name, restored, counted, brought up to the code's migrations and grants, switched on if it was. Whatever fails,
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
    const practice = (await practiceWithCode(client, slug)) ?? known
    if (await markOf(client, practice)) return { status: 'interrupted' }
    const { id, schema, role, status } = practice
    await begin(client, practice, 'restore')
    try {
      log.info({ practice: slug, settleMs }, 'practice switched off; waiting until every request has ended')
      await setTimeout(settleMs, undefined, { signal })
      const aside = newAside(id)
      await renameSchema(client, schema, aside)
      log.info({ practice: slug, schema: aside }, 'what the practice held is put aside')
      await restoreDump(client, options, { path: join(folder, dump.file), schema, rows: dump.rows, decrypter })
      const run = await migratePractice(client, { slug, schema, role }, { practiceFolder, log })
      if (run.status === 'failed') throw rootCause(run.error)
      const newer = await client.query<{ id: string }>(
        `select m.user_id as id from control.member m where m.organization_id = $1
          and not exists (select from ${pg.escapeIdentifier(schema)}.staff_member s where s.id = m.user_id)`,
        [id],
      )
      signal?.throwIfAborted()
      await inTransaction(client, async () => {
        await settle(client, aside)
        await unmark(client, schema)
        await setStatus(client, id, status)
      })
      const newerLogins = newer.rows.map((member) => member.id)
      return { status: 'restored', atWork: status === 'active', putAside: await asideOf(client, id), newerLogins }
    } catch (error) {
      return await undoAfter(error, practice, options)
    }
  })
}

export type PutBack =
  /** `interrupted`: what was put back is from before a restore, or a put-back, that was cut off. */
  | { status: 'put-back'; interrupted: boolean; putAside: string[] }
  | { status: 'not-registered' }
  /** No restore of it was cut off, and none left anything aside. */
  | { status: 'nothing-aside' }
  | { status: 'lock-held' }

/**
 * Bring a practice back to before a restore: one that was cut off before it could undo itself, or, when none was, the
 * last one, which turned out to be a mistake. For a mistake what is there now is put aside in its turn, nothing is
 * dropped, and a failure is undone as a restore's is.
 */
export async function putBack(
  options: Pick<RestoreOptions, 'url' | 'log' | 'signal'> & { practice: string; settleMs?: number },
): Promise<PutBack> {
  const { url, practice: slug, settleMs = SETTLE_MS, log, signal } = options
  return withWorkplace(url, async (client) => {
    if (!(await takeMigrateLock(client))) return { status: 'lock-held' }
    const practice = await practiceWithCode(client, slug)
    if (!practice) return { status: 'not-registered' }
    const { id, schema, role, status } = practice
    if (await undo(client, practice)) {
      return { status: 'put-back', interrupted: true, putAside: await asideOf(client, id) }
    }
    const [last] = await asideOf(client, id)
    if (!last) return { status: 'nothing-aside' }

    await begin(client, practice, 'put-back')
    try {
      log.info({ practice: slug, settleMs }, 'practice switched off; waiting until every request has ended')
      await setTimeout(settleMs, undefined, { signal })
      const aside = newAside(id)
      await inTransaction(client, async () => {
        await renameSchema(client, schema, aside)
        await renameSchema(client, last, schema)
      })
      // A deploy may have passed it by meanwhile.
      const folder = { practiceFolder: PRACTICE_MIGRATIONS_FOLDER, log }
      const run = await migratePractice(client, { slug, schema, role }, folder)
      if (run.status === 'failed') throw rootCause(run.error)
      signal?.throwIfAborted()
      await inTransaction(client, async () => {
        await unmark(client, aside)
        await setStatus(client, id, status)
      })
      return { status: 'put-back', interrupted: false, putAside: await asideOf(client, id) }
    } catch (error) {
      return await undoAfter(error, practice, options)
    }
  })
}

export type EverythingRestored =
  | {
      status: 'restored'
      practices: number
      /** Codes of the practices that the backup lacks (make.ts reported it): nothing is in them. */
      empty: string[]
      /** Codes of the practices that are switched off, as they were at the backup. */
      switchedOff: string[]
    }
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
      const registered = await client.query<Practice>(
        'select id, slug, schema_name as schema, role_name as role, status from control.practice order by slug',
      )
      const dumped = new Set(practices.map(({ practiceId }) => practiceId))
      const undumped = registered.rows.filter(({ id }) => !dumped.has(id))
      for (const { schema } of undumped) {
        begun.push(schema)
        await client.query(`create schema ${pg.escapeIdentifier(schema)}`)
      }
      // One whose restore was under way as the backup was made: that ended with the database it was in.
      for (const practice of registered.rows) await undo(client, practice)
      // A session signed out or taken away since the backup would be alive again: everyone signs in anew.
      await client.query('delete from control.session')
      await client.query('select pg_advisory_unlock($1)', [MIGRATE_LOCK_KEY])
      const run = await migrate({ url, log })
      if (run.status === 'failed') throw rootCause(run.error)
      if (run.status === 'lock-held') log.warn('somebody else migrates: run migrate once more when that has ended')
      const off = await client.query<{ slug: string }>(
        "select slug from control.practice where status = 'suspended' order by slug",
      )
      return {
        status: 'restored',
        practices: practices.length,
        // One that was being provisioned is in no dump either: provision-practice, run again, fills it.
        empty: undumped.flatMap(({ slug, status }) => (status === 'provisioning' ? [] : [slug])),
        switchedOff: off.rows.map(({ slug }) => slug),
      }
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
