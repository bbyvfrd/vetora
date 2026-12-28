import { count, sql } from 'drizzle-orm'
import { practiceWeekOf } from '../../platform/db/platform-tables.js'
import type { PracticeTransaction } from '../../platform/db/practice-transaction.js'
import { byWeek, type Days, isWithin } from '../../platform/weeks.js'
import { dispenseEvent } from './schema.js'

/** How many times a medicine was dispensed in each week (#121). */
export async function medicinesDispensed(tx: PracticeTransaction, days: Days): Promise<Map<string, number>> {
  const dispensedAt = sql`${dispenseEvent.occurredAt}`
  const rows = await tx
    .select({ week: practiceWeekOf(dispensedAt), count: count() })
    .from(dispenseEvent)
    .where(isWithin(dispensedAt, days))
    .groupBy(sql`1`)
  return byWeek(rows)
}
