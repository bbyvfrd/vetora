import { parseArgs } from 'node:util'
import type { Logger } from 'pino'
import { type ResetInput, resetInput } from './modules/identity-access/index.js'
import { ConfigError, loadConfig } from './platform/config.js'
import { closeDatabase } from './platform/db/index.js'
import { log as baseLog, scrubError } from './platform/log.js'

/**
 * What the operator commands about one login share (`reset-password`, `unlock-login`, `reset-two-factor`): the practice
 * code and the handle, the API's configuration, and a refusal of each that exits 1 having changed nothing. A refusal
 * is logged by option and what is wrong with it; never the value (AGENTS.md, Conventions).
 */
export async function loginCommand(spec: {
  command: string
  /** Does the work and logs its outcome; the exit code. */
  run: (input: ResetInput, log: Logger) => Promise<number>
}): Promise<number> {
  const log = baseLog.child({ command: spec.command })
  const usage = `usage: ${spec.command} --practice <code> --handle <handle>`

  let values: { practice?: string; handle?: string }
  try {
    const args = process.argv[2] === '--' ? process.argv.slice(3) : process.argv.slice(2)
    values = parseArgs({
      args,
      options: { practice: { type: 'string' }, handle: { type: 'string' } },
      strict: true,
    }).values
  } catch (error) {
    // The parser's message quotes the stray token, which can be a password typed as an argument: log its code only.
    const code = error instanceof Error && 'code' in error ? String(error.code) : 'unknown'
    log.fatal({ code }, usage)
    return 1
  }

  const parsed = resetInput.safeParse({ practiceCode: values.practice, handle: values.handle })
  if (!parsed.success) {
    const invalid = parsed.error.issues.map((issue) => ({
      option: issue.path[0] === 'practiceCode' ? '--practice' : '--handle',
      problem: issue.message,
    }))
    log.fatal({ invalid }, usage)
    return 1
  }

  try {
    loadConfig()
  } catch (error) {
    if (error instanceof ConfigError) {
      log.fatal({ variables: error.variables }, error.message)
      return 1
    }
    throw error
  }

  try {
    return await spec.run(parsed.data, log)
  } catch (error) {
    log.fatal({ err: scrubError(error) }, `${spec.command} did not complete`)
    return 1
  } finally {
    await closeDatabase()
  }
}
