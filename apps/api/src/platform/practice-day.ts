import { sql } from 'drizzle-orm'
import { practiceToday } from './db/platform-tables.js'
import { practiceContext } from './request-context.js'

/**
 * Today's date where the practice is, `YYYY-MM-DD`, read from the database clock in the request's transaction, for code
 * that compares a day or answers with one. It fails closed: without the practice's settings no day can be told.
 * @public
 */
export async function readPracticeToday(): Promise<string> {
  const { db } = practiceContext()
  const { rows } = await db.execute<{ day: string | null }>(sql`select ${practiceToday()}::text as day`)
  const day = rows[0]?.day
  if (!day) throw new Error('the practice has no settings row to read its time zone from')
  return day
}

/** An instant as a clock in the time zone shows it: its day, `YYYY-MM-DD`, and the time of it, `HH:MM`. @public */
export function wallClock(instant: Date, timeZone: string): { on: string; at: string } {
  const [on = '', at = ''] = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short' })
    .format(instant)
    .split(' ')
  return { on, at }
}
