import { and, asc, desc, eq, gte, isNull, lt, lte, type SQL, sql } from 'drizzle-orm'
import type { CurrencyCode } from '../../platform/db/domains.js'
import { location, practiceDayOf, staffMember } from '../../platform/db/platform-tables.js'
import { readPracticeToday } from '../../platform/practice-day.js'
import { practiceContext } from '../../platform/request-context.js'
import { currentReceipts } from './fiscal-receipts.js'
import type { PaymentMethod } from './payments.js'
import { cashDayClose, payment } from './schema.js'

/**
 * The till (#64; spec #59, "`cash_day_close`"; stories 15 to 17; ADR 0012), at the request's location: what a day took
 * by method, the day closed with the cash counted, and the day a payment counts in. A payment holds the location's row
 * shared while it is written and a close holds it alone, so a payment beside a close is in that close or in the next
 * day; the database takes the same locks and refuses what this code gets wrong (vetora.day_closed,
 * vetora.wrong_day_totals, vetora.day_to_come).
 */

/** The day a payment taken now counts in: today, or tomorrow once today is closed. Its location is held till the end. */
export async function openBusinessDate(): Promise<SQL<string>> {
  const { db, location: at } = practiceContext()
  await db.select({ id: location.id }).from(location).where(eq(location.id, at.id)).for('share')
  const today = practiceDayOf(sql`now()`)
  const closed = db
    .select({ id: cashDayClose.id })
    .from(cashDayClose)
    .where(and(eq(cashDayClose.locationId, at.id), eq(cashDayClose.businessDate, today)))
  return sql<string>`(${today} + case when exists ${closed} then 1 else 0 end)`
}

type Totals = Record<PaymentMethod, bigint>

export type TillDay = {
  day: string
  closable: boolean
  currency: CurrencyCode
  totals: Totals
  payments: {
    id: string
    occurredAt: Date
    amountMinor: bigint
    method: PaymentMethod
    clientId: string | null
    receivedBy: { id: string; displayName: string }
    fiscalReceiptNumber: string | null
  }[]
  close: {
    id: string
    countedCashMinor: bigint
    differenceMinor: bigint
    note: string | null
    closedBy: { id: string; displayName: string }
    closedAt: Date
  } | null
  openDays: string[]
}

const nothing = (): Totals => ({ cash: 0n, card: 0n, transfer: 0n })

/** What each branch was paid in a period, by method and less what it gave back (#114), by the day it counts in. */
export async function paidByBranch({ from, to }: { from: string; to: string }): Promise<Map<string, Totals>> {
  const { db } = practiceContext()
  const rows = await db
    .select({ branchId: payment.locationId, method: payment.method, total: sql<string>`sum(${payment.amountMinor})` })
    .from(payment)
    .where(and(gte(payment.businessDate, from), lte(payment.businessDate, to)))
    .groupBy(payment.locationId, payment.method)
  const byBranch = new Map<string, Totals>()
  for (const { branchId, method, total } of rows) {
    const paid = byBranch.get(branchId) ?? nothing()
    byBranch.set(branchId, paid)
    paid[method] = BigInt(total)
  }
  return byBranch
}

/** What the location took on a day, by method, less what it gave back. */
const totalsOf = async (day: string): Promise<Totals> =>
  (await paidByBranch({ from: day, to: day })).get(practiceContext().location.id) ?? nothing()

/** The day's close, with who made it. */
async function closeOf(day: string): Promise<TillDay['close']> {
  const { db, location: at } = practiceContext()
  const [row] = await db
    .select({
      id: cashDayClose.id,
      countedCashMinor: cashDayClose.countedCashMinor,
      differenceMinor: cashDayClose.differenceMinor,
      note: cashDayClose.note,
      closedBy: { id: staffMember.id, displayName: staffMember.displayName },
      closedAt: cashDayClose.closedAt,
    })
    .from(cashDayClose)
    .innerJoin(staffMember, eq(staffMember.id, cashDayClose.closedBy))
    .where(and(eq(cashDayClose.locationId, at.id), eq(cashDayClose.businessDate, day)))
  return row ?? null
}

/** The days before `today` that took money here and are not closed, the oldest first. */
async function openDaysBefore(today: string): Promise<string[]> {
  const { db, location: at } = practiceContext()
  const rows = await db
    .selectDistinct({ day: payment.businessDate })
    .from(payment)
    .leftJoin(
      cashDayClose,
      and(eq(cashDayClose.locationId, payment.locationId), eq(cashDayClose.businessDate, payment.businessDate)),
    )
    .where(and(eq(payment.locationId, at.id), lt(payment.businessDate, today), isNull(cashDayClose.id)))
    .orderBy(asc(payment.businessDate))
  return rows.map(({ day }) => day)
}

/** A day of the till, today when none is named. */
export async function tillDay(named?: string): Promise<TillDay> {
  const { db, location: at } = practiceContext()
  const now = await readPracticeToday()
  const day = named ?? now
  const rows = await db
    .select({
      id: payment.id,
      occurredAt: payment.occurredAt,
      amountMinor: payment.amountMinor,
      method: payment.method,
      clientId: payment.clientId,
      receivedBy: { id: staffMember.id, displayName: staffMember.displayName },
    })
    .from(payment)
    .innerJoin(staffMember, eq(staffMember.id, payment.receivedBy))
    .where(and(eq(payment.locationId, at.id), eq(payment.businessDate, day)))
    .orderBy(desc(payment.occurredAt), desc(payment.id))
  const receipts = await currentReceipts(rows.map(({ id }) => id))
  return {
    day,
    closable: day <= now,
    currency: 'AZN',
    totals: await totalsOf(day),
    payments: rows.map((row) => ({ ...row, fiscalReceiptNumber: receipts.get(row.id)?.number ?? null })),
    close: await closeOf(day),
    openDays: await openDaysBefore(now),
  }
}

export type DayCloseOutcome =
  /** Closed now, or already by this same close (a retry). */
  | { status: 'closed'; day: string }
  /** The close id names another. */
  | { status: 'taken' }
  /** Somebody closed the day already. */
  | { status: 'closed-already' }
  /** The day has not come. */
  | { status: 'to-come' }
  /** The day's cash is not what the person read: a payment or a refund came since. */
  | { status: 'cash-changed' }

/** Close a day of the till with the cash counted. */
export async function closeDay(input: {
  id: string
  day: string
  expectedCashMinor: bigint
  countedCashMinor: bigint
  note: string | null
}): Promise<DayCloseOutcome> {
  const { db, location: at, actor } = practiceContext()
  const { id, day, countedCashMinor, note } = input
  await db.select({ id: location.id }).from(location).where(eq(location.id, at.id)).for('no key update')
  const [stored] = await db.select().from(cashDayClose).where(eq(cashDayClose.id, id))
  if (stored) {
    const same =
      stored.locationId === at.id &&
      stored.businessDate === day &&
      stored.countedCashMinor === countedCashMinor &&
      stored.note === note
    return same ? { status: 'closed', day } : { status: 'taken' }
  }
  if (await closeOf(day)) return { status: 'closed-already' }
  if (day > (await readPracticeToday())) return { status: 'to-come' }
  const totals = await totalsOf(day)
  if (totals.cash !== input.expectedCashMinor) return { status: 'cash-changed' }
  const inserted = await db
    .insert(cashDayClose)
    .values({
      id,
      locationId: at.id,
      businessDate: day,
      expectedCashMinor: totals.cash,
      countedCashMinor,
      cardTotalMinor: totals.card,
      transferTotalMinor: totals.transfer,
      differenceMinor: countedCashMinor - totals.cash,
      closedBy: actor.id,
      note,
    })
    // Only another location's close, whose row this one does not hold, can have come in under the id.
    .onConflictDoNothing({ target: cashDayClose.id })
    .returning({ id: cashDayClose.id })
  return inserted.length === 0 ? { status: 'taken' } : { status: 'closed', day }
}
