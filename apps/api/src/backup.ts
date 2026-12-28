import './instrument.js'
import { parseArgs } from 'node:util'
import { lacking, makeBackup } from './platform/backup/make.js'
import { backupName, lastDue } from './platform/backup/manifest.js'
import { type BackupConfig, type Config, ConfigError, loadBackupConfig, loadConfig } from './platform/config.js'
import { log as baseLog } from './platform/log.js'
import { reportError, reportsSent } from './platform/reports.js'

/**
 * `backup`: the process beside the API that sees to it that last night's backup is there (ADR 0023). Every quarter of
 * an hour it looks for it in every destination and makes what is missing, so a night the server was down, or a try that
 * failed, is made up for. On a server it is the `backup` role of the Kamal config; `backup --now` makes one at once, for
 * the moment before something risky, and ends: `kamal app exec --roles backup 'node apps/api/dist/backup.js --now'`.
 *
 * Exit codes of `--now`: 0 the backup is made, 1 it is not everywhere or lacks a practice, 2 another one, a migration or a restore is under way,
 * or there is one of this minute.
 */
const log = baseLog.child({ command: 'backup' })

const LOOK_EVERY_MS = 15 * 60_000

type Configs = { config: BackupConfig; files: Config }

/** Make the backup of a moment, and say how it went; a failure is reported. */
async function make({ config, files }: Configs, at: Date): Promise<number> {
  try {
    const outcome = await makeBackup({ config, files, at, version: process.env.KAMAL_VERSION ?? 'dev', log })
    if (outcome.status === 'busy') {
      log.info('another backup, a migration or a restore is under way')
      return 2
    }
    if (outcome.status === 'there-already') {
      log.warn({ backup: backupName(at) }, 'there is a backup of this minute already: try again in the next')
      return 2
    }
    if (outcome.status === 'no-practices') {
      log.warn('there is no clinic to back up')
      return 1
    }
    const { status, ...made } = outcome
    log.info(made, 'backup made')
    return made.unreadable.length > 0 ? 1 : 0
  } catch (error) {
    reportError('the backup was not made', error, { backup: backupName(at) }, log)
    return 1
  }
}

/** Look for last night's backup now and every quarter of an hour, for as long as the process lives. */
async function watch(configs: Configs): Promise<never> {
  // Nothing to finish: what was begun has no manifest, and the next process makes it again.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => process.exit(0))
  log.info({ destinations: configs.config.destinations.length }, 'watching over the backups')
  for (;;) {
    const due = lastDue(new Date())
    if ((await lacking(configs.config, due, log)).length > 0) await make(configs, due)
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS))
  }
}

async function main(): Promise<number> {
  let now: boolean
  try {
    const args = process.argv[2] === '--' ? process.argv.slice(3) : process.argv.slice(2)
    now = parseArgs({ args, options: { now: { type: 'boolean', default: false } }, strict: true }).values.now
  } catch {
    log.fatal('usage: backup [--now]')
    return 1
  }
  let configs: Configs
  try {
    configs = { config: loadBackupConfig(), files: loadConfig() }
  } catch (error) {
    const variables = error instanceof ConfigError ? error.variables.join(', ') : undefined
    reportError('the backups are not configured', error, { variables }, log)
    return 1
  }
  return now ? make(configs, new Date()) : watch(configs)
}

const code = await main()
await reportsSent()
// Ended here: a report that Sentry never answers would keep the process waiting for it.
process.exit(code)
