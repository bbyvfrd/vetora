import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import type { Logger } from 'pino'
import type { z } from 'zod'
import { ConfigError, loadMigratorConfig } from './platform/config.js'
import { log as baseLog, scrubError } from './platform/log.js'

/**
 * What the operator commands that read a JSON file share (`load-services`, `load-products`, `receive-stock`): the
 * arguments, the file, the migrator's URL, and a refusal of each that exits 1 having written nothing. A refusal is
 * logged by option, or by the path in the file, and what is wrong with it; never the value (AGENTS.md, Conventions).
 */
export async function fileCommand<Input extends z.ZodType, File extends z.ZodType>(spec: {
  command: string
  usage: string
  /** The options beside `--file`, by the input's field each fills. */
  options: Record<keyof z.input<Input> & string, string>
  input: Input
  file: File
  /** The file and what it holds, as a refusal names them: "the services file is not a list of services". */
  fileName: string
  fileHolds: string
  /** Does the work and logs its outcome; the exit code. */
  run: (job: { migratorUrl: string; input: z.output<Input>; file: z.output<File>; log: Logger }) => Promise<number>
}): Promise<number> {
  const log = baseLog.child({ command: spec.command })
  const optionOf = new Map(Object.entries<string>(spec.options))

  let values: Record<string, string | boolean | undefined>
  try {
    const args = process.argv[2] === '--' ? process.argv.slice(3) : process.argv.slice(2)
    const options = Object.fromEntries(
      [...optionOf.values(), 'file'].map((name) => [name, { type: 'string' as const }]),
    )
    values = parseArgs({ args, options, strict: true }).values
  } catch (error) {
    // The parser's message quotes the stray token: log its code only.
    log.fatal({ code: codeOf(error) }, spec.usage)
    return 1
  }

  const input = spec.input.safeParse(
    Object.fromEntries([...optionOf].map(([field, option]) => [field, values[option]])),
  )
  const path = values.file
  if (!input.success || typeof path !== 'string' || path === '') {
    const invalid = (input.error?.issues ?? []).map((issue) => ({
      option: `--${optionOf.get(String(issue.path[0]))}`,
      problem: issue.message,
    }))
    if (!path) invalid.push({ option: '--file', problem: `the path of the ${spec.fileName}` })
    log.fatal({ invalid }, spec.usage)
    return 1
  }

  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    log.fatal({ code: codeOf(error) }, `the ${spec.fileName} could not be read`)
    return 1
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    log.fatal(`the ${spec.fileName} is not JSON`)
    return 1
  }
  const file = spec.file.safeParse(json)
  if (!file.success) {
    // Where each problem is (the entry and its field) and what it is; never the value.
    const invalid = file.error.issues.map((issue) => ({ path: issue.path.join('.'), problem: issue.message }))
    log.fatal({ invalid }, `the ${spec.fileName} is not ${spec.fileHolds}`)
    return 1
  }

  try {
    const migratorUrl = loadMigratorConfig().DATABASE_URL_MIGRATOR
    return await spec.run({ migratorUrl, input: input.data, file: file.data, log })
  } catch (error) {
    if (error instanceof ConfigError) log.fatal({ variables: error.variables }, error.message)
    else log.fatal({ err: scrubError(error) }, `${spec.command} did not complete`)
    return 1
  }
}

const codeOf = (error: unknown) => (error instanceof Error && 'code' in error ? String(error.code) : 'unknown')
