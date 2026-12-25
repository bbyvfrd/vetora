import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { practiceContext } from '../../platform/request-context.js'
import { invoice, invoiceLine } from './schema.js'

/**
 * What a discount comes to (#60; IN-4; spec 0002, "Value sourcing": Give a discount; ADR 0012). A line's own is worked out
 * against that line; the whole invoice's is worked out against its lines together and split over them by largest
 * remainder, so the parts always add up to it, and worked out again whenever a line changes.
 */

/** A discount as it is given: a percentage or an amount, with its reason. */
export type DiscountInput = { reason: string } & (
  | { type: 'percent'; percent: number }
  | { type: 'amount'; amountMinor: bigint }
)

/** The size a discount was given as; neither when there is none. */
type Size = { percent: number | null; amountMinor: bigint | null }

/** What `size` takes off `grossMinor`: a percentage rounded half up, an amount as it is, never more than the gross. */
function comesTo(size: Size, grossMinor: bigint): bigint {
  // A percentage has two decimals at most, so in hundredths it is a whole number.
  const off =
    size.percent === null
      ? (size.amountMinor ?? 0n)
      : (grossMinor * BigInt(Math.round(size.percent * 100)) + 5_000n) / 10_000n
  return off < grossMinor ? off : grossMinor
}

/**
 * `totalMinor` split over the lines in proportion to their gross, each part at most its line's: every line takes the
 * whole part of its share, and the minor units left over go to the largest remainders, the earlier line first in a tie.
 */
export function splitDiscount(totalMinor: bigint, grossMinor: readonly bigint[]): bigint[] {
  const sum = grossMinor.reduce((total, gross) => total + gross, 0n)
  if (sum === 0n) return grossMinor.map(() => 0n)
  const parts = grossMinor.map((gross) => (totalMinor * gross) / sum)
  const left = totalMinor - parts.reduce((total, part) => total + part, 0n)
  const byRemainder = grossMinor
    .map((gross, index) => ({ index, remainder: (totalMinor * gross) % sum }))
    .toSorted((a, b) => (a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1))
  for (const { index } of byRemainder.slice(0, Number(left))) parts[index] = (parts[index] ?? 0n) + 1n
  return parts
}

/** Quantity times the unit price, rounded half up in the database's numeric arithmetic, as the line's check has it. */
export const grossOf = sql<string>`round(${invoiceLine.quantity} * ${invoiceLine.unitPriceMinor})`

/**
 * Write what the discounts of a draft invoice come to onto its live lines, after a line or a discount changed: the
 * whole invoice's while it has one, which leaves no line one of its own, else each line's own, as it was given. The
 * caller holds the invoice's lock.
 */
export async function reprice(invoiceId: string): Promise<void> {
  const { db } = practiceContext()
  const [whole] = await db
    .select({ percent: invoice.discountPercent, amountMinor: invoice.discountMinor, reason: invoice.discountReason })
    .from(invoice)
    .where(eq(invoice.id, invoiceId))
  if (!whole) throw new Error('the locked invoice is not there')
  const rows = await db
    .select({
      id: invoiceLine.id,
      gross: grossOf,
      percent: invoiceLine.discountPercent,
      amountMinor: invoiceLine.discountGivenMinor,
      reason: invoiceLine.discountReason,
    })
    .from(invoiceLine)
    .where(and(eq(invoiceLine.invoiceId, invoiceId), isNull(invoiceLine.removedAt)))
    .orderBy(asc(invoiceLine.sort), asc(invoiceLine.id))
  const lines = rows.map((row) => ({ ...row, gross: BigInt(row.gross) }))
  const stands = whole.reason !== null
  const parts = stands
    ? splitDiscount(
        comesTo(
          whole,
          lines.reduce((sum, line) => sum + line.gross, 0n),
        ),
        lines.map((line) => line.gross),
      )
    : lines.map((line) => comesTo(line, line.gross))
  for (const [index, line] of lines.entries()) {
    const discountMinor = parts[index] ?? 0n
    await db
      .update(invoiceLine)
      .set({
        discountPercent: stands ? null : line.percent,
        discountGivenMinor: stands ? null : line.amountMinor,
        discountMinor,
        discountReason: stands ? whole.reason : line.reason,
        totalMinor: line.gross - discountMinor,
      })
      .where(eq(invoiceLine.id, line.id))
  }
}
