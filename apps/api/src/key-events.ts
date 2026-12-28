import { parseArgs } from 'node:util'
import { z } from 'zod'
import { invoicesPaid } from './modules/billing/index.js'
import { visitsCompleted } from './modules/clinical-record/index.js'
import { medicinesDispensed } from './modules/prescription-dispensing/index.js'
import { ConfigError, loadReaderConfig } from './platform/config.js'
import { readPractices } from './platform/db/read-practices.js'
import { log as baseLog, scrubError } from './platform/log.js'
import { weeksOf } from './platform/weeks.js'

/**
 * `key-events`: what each clinic did, week by week (#121): visits completed, medicines dispensed, invoices paid in full.
 * Counted from the clinic's own records, in its own days, whenever it is asked; nothing about anyone's use is collected.
 * One line for each clinic and week, the columns parted by tabs, so it can be pasted into a table. Locally
 * `pnpm --filter @vetora/api key-events`; on a server `kamal app exec --roles backup 'node apps/api/dist/key-events.js'`,
 * which has vetora_backup's URL.
 *
 * Exit codes: 0 counted, 1 an argument is invalid, no practice has the code, or the run did not complete.
 */
const log = baseLog.child({ command: 'key-events' })

const USAGE = 'usage: key-events [--from <YYYY-MM-DD>] [--to <YYYY-MM-DD>] [--practice <code>]'

const input = z
  .strictObject({ from: z.iso.date().optional(), to: z.iso.date().optional(), practice: z.string().min(1).optional() })
  .refine(({ from, to }) => !from || !to || from <= to)

function readArguments() {
  try {
    const args = process.argv[2] === '--' ? process.argv.slice(3) : process.argv.slice(2)
    const options = { from: { type: 'string' }, to: { type: 'string' }, practice: { type: 'string' } } as const
    return input.safeParse({ ...parseArgs({ args, options, strict: true }).values }).data
  } catch {
    return undefined
  }
}

async function main(): Promise<number> {
  const asked = readArguments()
  if (!asked) {
    log.fatal(USAGE)
    return 1
  }
  try {
    const url = loadReaderConfig().DATABASE_URL_BACKUP
    const clinics = await readPractices({ url, command: 'key-events', practiceCode: asked.practice }, countWeeks(asked))
    if (!clinics) {
      log.fatal({ practice: asked.practice }, 'no practice has that code')
      return 1
    }
    const heading = ['practice', 'week_from', 'visits_completed', 'medicines_dispensed', 'invoices_paid']
    for (const line of [heading, ...clinics.flat()]) process.stdout.write(`${line.join('\t')}\n`)
    return 0
  } catch (error) {
    if (error instanceof ConfigError) log.fatal({ variables: error.variables }, error.message)
    else log.fatal({ err: scrubError(error) }, 'key-events did not complete')
    return 1
  }
}

/** A practice's lines, one for each week, the weeks in which nothing happened as well. */
function countWeeks(asked: { from?: string; to?: string }): Parameters<typeof readPractices<string[][]>>[1] {
  return async (tx, { slug }) => {
    const { days, weeks } = await weeksOf(tx, asked)
    const counts = [await visitsCompleted(tx, days), await medicinesDispensed(tx, days), await invoicesPaid(tx, days)]
    return weeks.map((week) => [slug, week, ...counts.map((count) => String(count.get(week) ?? 0))])
  }
}

process.exitCode = await main()
