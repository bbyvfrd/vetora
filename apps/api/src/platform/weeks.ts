import { and, type SQL, sql } from 'drizzle-orm'
import { practiceDayOf, practiceToday } from './db/platform-tables.js'
import type { PracticeTransaction } from './db/practice-transaction.js'

/**
 * Weeks as the operator's counts read them (#121): from Monday, in the practice's own days. Read inside a practice
 * transaction, which is handed over because a command has no request context.
 */

/**
 * The days counted, both included, `YYYY-MM-DD`.
 * @public
 */
export type Days = { from: string; to: string }

/**
 * Whether an instant falls on one of the days.
 * @public
 */
export const isWithin = (instant: SQL, { from, to }: Days) =>
  and(sql`${practiceDayOf(instant)} >= ${from}`, sql`${practiceDayOf(instant)} <= ${to}`)

/**
 * How many rows fell in each week, by its Monday: what counted by week comes back as.
 * @public
 */
export const byWeek = (rows: { week: string; count: number }[]) => new Map(rows.map(({ week, count }) => [week, count]))

/** The days asked for, the last four weeks up to today unless said otherwise, and the Mondays of their weeks. */
export async function weeksOf(tx: PracticeTransaction, asked: Partial<Days>): Promise<{ days: Days; weeks: string[] }> {
  const { rows } = await tx.execute<{ from: string; to: string; weeks: string[] }>(sql`
    with days as (
      select coalesce(${asked.from ?? null}::date, (date_trunc('week', last) - interval '3 weeks')::date) as first, last
        from (select coalesce(${asked.to ?? null}::date, ${practiceToday()}) as last) as until)
    select first::text as "from", last::text as "to",
        array(select week::date::text
          from generate_series(date_trunc('week', first::timestamp), last::timestamp, interval '1 week') as week) as weeks
      from days`)
  const [row] = rows
  if (!row?.to) throw new Error('the practice has no settings row to read its time zone from')
  return { days: { from: row.from, to: row.to }, weeks: row.weeks }
}
