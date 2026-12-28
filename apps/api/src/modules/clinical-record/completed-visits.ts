import { and, count, eq, sql } from 'drizzle-orm'
import { practiceWeekOf } from '../../platform/db/platform-tables.js'
import type { PracticeTransaction } from '../../platform/db/practice-transaction.js'
import { byWeek, type Days, isWithin } from '../../platform/weeks.js'
import { encounter } from './schema.js'

/** How many visits were completed in each week (#121), in the week they were completed in. */
export async function visitsCompleted(tx: PracticeTransaction, days: Days): Promise<Map<string, number>> {
  const completedAt = sql`${encounter.finalisedAt}`
  const rows = await tx
    .select({ week: practiceWeekOf(completedAt), count: count() })
    .from(encounter)
    .where(and(eq(encounter.status, 'finalised'), isWithin(completedAt, days)))
    .groupBy(sql`1`)
  return byWeek(rows)
}
