import { and, count, eq, isNotNull, sql } from 'drizzle-orm'
import { practiceWeekOf } from '../../platform/db/platform-tables.js'
import type { PracticeTransaction } from '../../platform/db/practice-transaction.js'
import { byWeek, type Days, isWithin } from '../../platform/weeks.js'
import { invoice, paymentAllocation } from './schema.js'
import { remainder } from './settlement.js'

/**
 * How many invoices were paid in full in each week (#121): in the week the last money reached them, or they were issued
 * when it had come before. One that cost nothing was never paid, and a corrected one is not an invoice any more.
 */
export async function invoicesPaid(tx: PracticeTransaction, days: Days): Promise<Map<string, number>> {
  const paid = tx.$with('paid').as(
    tx
      .select({
        paidAt: sql<Date>`greatest(${invoice.issuedAt}, (select max(${paymentAllocation.createdAt})
          from ${paymentAllocation} where ${paymentAllocation.invoiceId} = ${invoice.id}
            and ${paymentAllocation.amountMinor} > 0))`.as('paid_at'),
      })
      .from(invoice)
      .where(
        and(
          eq(invoice.status, 'issued'),
          sql`${remainder} = 0`,
          sql`exists (select from ${paymentAllocation} where ${paymentAllocation.invoiceId} = ${invoice.id})`,
        ),
      ),
  )
  const paidAt = sql`${paid.paidAt}`
  const rows = await tx
    .with(paid)
    .select({ week: practiceWeekOf(paidAt), count: count() })
    .from(paid)
    .where(and(isNotNull(paid.paidAt), isWithin(paidAt, days)))
    .groupBy(sql`1`)
  return byWeek(rows)
}
