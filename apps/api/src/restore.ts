import { parseArgs } from 'node:util'
import { WrongKey } from './platform/backup/dump.js'
import {
  type BackupSource,
  backupsIn,
  putBack,
  restoreEverything,
  restoreFiles,
  restorePractice,
} from './platform/backup/restore.js'
import { openVault, VaultError } from './platform/backup/vault.js'
import { ConfigError, loadBackupConfig, loadConfig, loadMigratorConfig } from './platform/config.js'
import { log as baseLog, scrubError } from './platform/log.js'
import { readSecret } from './platform/prompt.js'

/**
 * `restore`: brings back what the backups hold (ADR 0023; the whole procedure is in infra/runbook.md).
 *
 *   restore --list                                    the backups there are, the newest first
 *   restore --from <backup|latest> --practice <code>  one clinic as it was, beside the others at work
 *   restore --put-back --practice <code>              a clinic as it was before a restore that was cut off, or before its
 *                                                     last one, when that was a mistake; nothing is dropped
 *   restore --from <backup|latest> --everything       the whole database, into an empty one
 *   restore --files [--practice <code>]               the patients' files that are missing from their bucket
 *
 * `--offsite` reads from the second provider. The private key is asked for at a hidden prompt, or read from standard
 * input, and is never an argument. On a server:
 * `kamal app exec --interactive --roles backup 'node apps/api/dist/restore.js --list'`.
 *
 * Stopped (Ctrl-C, a lost terminal), it undoes what it began. Exit codes: 0 done, 1 nothing was changed, or what was
 * begun is undone, 2 a migration, a backup being made or another
 * restore holds the lock.
 */
const log = baseLog.child({ command: 'restore' })

const USAGE =
  'usage: restore --list | --from <backup|latest> (--practice <code> | --everything) | --files [--practice <code>] | --put-back --practice <code>; with --offsite from the second provider'

type Task =
  | { kind: 'list' }
  | { kind: 'practice'; from: string; practice: string }
  | { kind: 'everything'; from: string }
  | { kind: 'files'; practice?: string }
  | { kind: 'put-back'; practice: string }

const KINDS = ['list', 'everything', 'files', 'put-back'] as const

/** The task, when it has the backup and the practice it needs and no others. */
function taskOf(
  kind: Task['kind'],
  { from, practice, offsite }: { from?: string; practice?: string; offsite: boolean },
): Task | undefined {
  switch (kind) {
    case 'list':
      return from || practice ? undefined : { kind }
    case 'files':
      return from ? undefined : { kind, practice }
    case 'everything':
      return from && !practice ? { kind, from } : undefined
    case 'practice':
      return from && practice ? { kind, from, practice } : undefined
    case 'put-back':
      return practice && !from && !offsite ? { kind, practice } : undefined
  }
}

/** What the arguments ask for, or undefined when they ask for nothing or for two things. */
function readArguments(argv: string[]): { task: Task; offsite: boolean } | undefined {
  try {
    const { values } = parseArgs({
      args: argv[0] === '--' ? argv.slice(1) : argv,
      options: {
        list: { type: 'boolean', default: false },
        from: { type: 'string' },
        practice: { type: 'string' },
        everything: { type: 'boolean', default: false },
        files: { type: 'boolean', default: false },
        'put-back': { type: 'boolean', default: false },
        offsite: { type: 'boolean', default: false },
      },
      strict: true,
    })
    const [kind = 'practice', another] = KINDS.filter((name) => values[name])
    const task = another ? undefined : taskOf(kind, values)
    return task && { task, offsite: values.offsite }
  } catch {
    return undefined
  }
}

async function main(): Promise<number> {
  const asked = readArguments(process.argv.slice(2))
  if (!asked) {
    log.fatal(USAGE)
    return 1
  }
  const { task, offsite } = asked
  const url = loadMigratorConfig().DATABASE_URL_MIGRATOR
  if (task.kind === 'put-back') return bringBack(url, task.practice)
  const destination = loadBackupConfig().destinations[offsite ? 1 : 0]
  if (!destination) {
    log.fatal('there is no second provider: the OFFSITE_S3_ variables are not set')
    return 1
  }
  const vault = openVault(destination)

  if (task.kind === 'list') {
    const names = await backupsIn(vault)
    const lines = names.map(async (name) => {
      const manifest = await vault.manifest(name).catch(() => undefined)
      if (!manifest) return [name, 'its manifest cannot be read']
      return [name, manifest.takenAt, `${manifest.practices.length} clinics`, `version ${manifest.version}`]
    })
    for (const line of await Promise.all(lines)) process.stdout.write(`${line.join('\t')}\n`)
    return 0
  }
  if (task.kind === 'files') return bringFiles(vault, url, task.practice)

  const name = task.from === 'latest' ? (await backupsIn(vault))[0] : task.from
  const manifest = name ? await vault.manifest(name) : undefined
  if (!name || !manifest) {
    log.fatal({ backup: name }, 'there is no such backup; --list names those there are')
    return 1
  }
  log.info({ backup: name, takenAt: manifest.takenAt, practices: manifest.practices.length }, 'backup found')
  const source: BackupSource = { vault, name, manifest, identity: await readKey() }
  return task.kind === 'practice' ? bringPractice(source, url, task.practice) : bringEverything(source, url)
}

const readKey = () => readSecret('the private key of the backups')

async function bringFiles(vault: BackupSource['vault'], url: string, practice: string | undefined): Promise<number> {
  const outcome = await restoreFiles({
    vault,
    identity: await readKey(),
    files: openVault(loadConfig()),
    url,
    practice,
  })
  if (outcome.status === 'not-registered') return unknownPractice(practice ?? '')
  log.info({ files: outcome.files }, 'the files that were missing are back')
  return 0
}

/** Aborts when the command is told to stop, so that a restore undoes what it began before the process ends. */
function toldToStop(): AbortSignal {
  const controller = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      if (!controller.signal.aborted) log.warn('told to stop: putting back what was there')
      controller.abort(new Error('the restore was stopped'))
    })
  }
  return controller.signal
}

function unknownPractice(practice: string): number {
  log.fatal({ practice }, 'no practice has that code')
  return 1
}

function lockHeld(): number {
  log.warn('a migration, a backup being made or another restore is under way: try again when it has ended')
  return 2
}

/** Says where what a practice held before is kept, and how to be rid of it. */
function sayPutAside(putAside: string[]): void {
  for (const schema of putAside) log.info(`kept aside; once nothing in it is missed: drop schema "${schema}" cascade`)
}

async function bringBack(url: string, practice: string): Promise<number> {
  const outcome = await putBack({ url, practice, log, signal: toldToStop() })
  switch (outcome.status) {
    case 'put-back':
      log.info(
        { practice },
        outcome.interrupted
          ? 'the practice is as it was before the restore that was cut off; its staff can go on within half a minute'
          : 'the practice is as it was before its last restore; its staff can go on within half a minute',
      )
      sayPutAside(outcome.putAside)
      return 0
    case 'not-registered':
      return unknownPractice(practice)
    case 'nothing-aside':
      log.fatal(
        { practice },
        'no restore of the practice was cut off, and none left anything aside: nothing was changed',
      )
      return 1
    case 'lock-held':
      return lockHeld()
  }
}

async function bringPractice(source: BackupSource, url: string, practice: string): Promise<number> {
  const outcome = await restorePractice({ ...source, url, practice, log, signal: toldToStop() })
  switch (outcome.status) {
    case 'restored': {
      const { atWork, putAside, newerLogins } = outcome
      if (newerLogins.length > 0) {
        log.warn({ practice, logins: newerLogins }, 'these logins are newer than the backup: add their staff again')
      }
      log.info(
        { practice },
        atWork
          ? 'the practice is as the backup has it; its staff can go on within half a minute'
          : 'the practice is as the backup has it, and still switched off, as it was',
      )
      sayPutAside(putAside)
      return 0
    }
    case 'not-registered':
      return unknownPractice(practice)
    case 'interrupted':
      log.fatal({ practice }, 'an earlier restore of it was cut off half way: run --put-back first')
      return 1
    case 'not-in-backup':
      log.fatal({ practice, backup: source.name }, 'the practice is not in that backup')
      return 1
    case 'lock-held':
      return lockHeld()
  }
}

async function bringEverything(source: BackupSource, url: string): Promise<number> {
  const outcome = await restoreEverything({ ...source, url, log, signal: toldToStop() })
  switch (outcome.status) {
    case 'restored':
      log.info({ practices: outcome.practices }, 'the database is as the backup has it; everyone signs in anew')
      if (outcome.switchedOff.length > 0) {
        log.warn({ practices: outcome.switchedOff }, 'these practices are switched off, as they were at the backup')
      }
      if (outcome.empty.length > 0) {
        log.error(
          { practices: outcome.empty },
          'THESE PRACTICES ARE EMPTY: restore each of them from an earlier backup',
        )
        return 1
      }
      return 0
    case 'not-empty':
      log.fatal('the database is not empty: --everything goes into one that has the base roles and nothing else')
      return 1
    case 'lock-held':
      return lockHeld()
  }
}

process.exitCode = await main().catch((error: unknown) => {
  // These say what the operator can do about it, and quote nothing of the data.
  if (error instanceof ConfigError) log.fatal({ variables: error.variables }, error.message)
  else if (error instanceof WrongKey || error instanceof VaultError) log.fatal(error.message)
  else log.fatal({ err: scrubError(error) }, 'the restore did not complete')
  return 1
})
