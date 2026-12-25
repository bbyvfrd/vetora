import { and, asc, eq, gt, isNotNull, sql } from 'drizzle-orm'
import { allocatePayment, type CurrencyCode } from '../../platform/db/domains.js'
import { practiceContext } from '../../platform/request-context.js'
import { holdClient } from '../client/index.js'
import { invoice, invoiceLine, payment, paymentAllocation } from './schema.js'

/**
 * How a client's payments settle their invoices (#61; spec #59, "Allocation", "Locking", "Issue"; BL-5, IN-4): what they owe
 * and what they paid ahead are worked out from the allocations, never stored, and `settle()` brings the two together
 * whenever a payment is taken or an invoice issued. The database holds the bounds at commit whatever this code does
 * (vetora.incomplete_allocation).
 */

/**
 * Hold the client an invoice is for, before the invoice's own row, as everything that moves a client's money does: two
 * payments, a payment and an issue of one client run one after the other, each counting the one before. An invoice's
 * client is fixed when it is made, so it is read before the lock. Null when there is no such invoice, or it has no
 * client: a counter sale's (feature 10), which nothing makes yet.
 */
export async function holdClientOf(invoiceId: string): Promise<string | null> {
  const { db } = practiceContext()
  const [row] = await db.select({ clientId: invoice.clientId }).from(invoice).where(eq(invoice.id, invoiceId))
  if (!row?.clientId) return null
  await holdClient(row.clientId)
  return row.clientId
}

/** What a client owes on issued invoices, the oldest first, and what they paid that no invoice has taken yet. */
export type ClientDebt = {
  unpaid: { invoiceId: string; visitId: string | null; number: string; issuedAt: Date; remainderMinor: bigint }[]
  prepaymentMinor: bigint
  currency: CurrencyCode
}

/** An invoice's live lines less its allocations; what is owed of it once it is issued. */
const remainder = sql<string>`(
  (select coalesce(sum(${invoiceLine.totalMinor}), 0) from ${invoiceLine}
    where ${invoiceLine.invoiceId} = ${invoice.id} and ${invoiceLine.removedAt} is null)
  - (select coalesce(sum(${paymentAllocation.amountMinor}), 0) from ${paymentAllocation}
    where ${paymentAllocation.invoiceId} = ${invoice.id}))`

/** A payment less its allocations: what of it no invoice has taken. */
const unused = sql<string>`(${payment.amountMinor}
  - (select coalesce(sum(${paymentAllocation.amountMinor}), 0) from ${paymentAllocation}
    where ${paymentAllocation.paymentId} = ${payment.id}))`

async function unpaidInvoices(clientId: string) {
  const { db } = practiceContext()
  const rows = await db
    .select({
      invoiceId: invoice.id,
      visitId: invoice.encounterId,
      number: invoice.number,
      issuedAt: invoice.issuedAt,
      remainder,
    })
    .from(invoice)
    .where(
      and(
        eq(invoice.clientId, clientId),
        eq(invoice.status, 'issued'),
        isNotNull(invoice.issuedAt),
        gt(remainder, sql`0`),
      ),
    )
    .orderBy(asc(invoice.issuedAt), asc(invoice.id))
  return rows.map(({ number, issuedAt, remainder: left, ...row }) => {
    // invoice_issued_check: an issued invoice has both.
    if (number === null || issuedAt === null) throw new Error('an issued invoice without its number or its date')
    return { ...row, number, issuedAt, remainderMinor: BigInt(left) }
  })
}

/** The client's payments something is left of, the oldest first. */
async function unusedPayments(clientId: string) {
  const { db } = practiceContext()
  const rows = await db
    .select({ id: payment.id, unused })
    .from(payment)
    .where(and(eq(payment.clientId, clientId), gt(unused, sql`0`)))
    .orderBy(asc(payment.occurredAt), asc(payment.id))
  return rows.map((row) => ({ id: row.id, unusedMinor: BigInt(row.unused) }))
}

/** What a payment of this client would settle, and what is waiting to (one currency per practice today). */
export async function clientDebt(clientId: string): Promise<ClientDebt> {
  const paid = await unusedPayments(clientId)
  return {
    unpaid: await unpaidInvoices(clientId),
    prepaymentMinor: paid.reduce((sum, { unusedMinor }) => sum + unusedMinor, 0n),
    currency: 'AZN',
  }
}

/**
 * Settle the client's issued invoices with what is left of their payments, the oldest payment first: `firstInvoiceId`,
 * the one being paid or issued, when there is one, then the others from the oldest. The caller holds the client.
 */
export async function settle(clientId: string, firstInvoiceId?: string): Promise<void> {
  const { db } = practiceContext()
  const unpaid = await unpaidInvoices(clientId)
  let owed = [
    ...unpaid.filter(({ invoiceId }) => invoiceId === firstInvoiceId),
    ...unpaid.filter(({ invoiceId }) => invoiceId !== firstInvoiceId),
  ].map(({ invoiceId, remainderMinor }) => ({ invoiceId, remainderMinor: Number(remainderMinor) }))
  for (const { id: paymentId, unusedMinor } of await unusedPayments(clientId)) {
    const { allocations, owed: rest } = allocatePayment(Number(unusedMinor), owed)
    if (allocations.length === 0) return
    await db
      .insert(paymentAllocation)
      .values(
        allocations.map(({ invoiceId, amountMinor }) => ({ paymentId, invoiceId, amountMinor: BigInt(amountMinor) })),
      )
    owed = rest
  }
}
