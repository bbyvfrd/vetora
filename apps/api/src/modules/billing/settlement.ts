import { and, asc, desc, eq, gt, isNotNull, isNull, type SQL, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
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

/**
 * What a client owes on issued invoices, the oldest first, and what they paid that no invoice has taken yet: a
 * Prepayment, which settles whatever comes next, and what was paid of a corrected invoice, held for the draft in its
 * place until that is issued (#63).
 */
export type ClientDebt = {
  unpaid: { invoiceId: string; visitId: string | null; number: string; issuedAt: Date; remainderMinor: bigint }[]
  prepaymentMinor: bigint
  held: Held[]
  currency: CurrencyCode
}

/** An invoice's live lines less its allocations; what is owed of it once it is issued. */
const remainder = sql<string>`(
  (select coalesce(sum(${invoiceLine.totalMinor}), 0) from ${invoiceLine}
    where ${invoiceLine.invoiceId} = ${invoice.id} and ${invoiceLine.removedAt} is null)
  - (select coalesce(sum(${paymentAllocation.amountMinor}), 0) from ${paymentAllocation}
    where ${paymentAllocation.invoiceId} = ${invoice.id}))`

const refund = alias(payment, 'refund')
/** A payment less its allocations and its refunds: what of it is still there. Below zero for a refund. */
const unused = sql<string>`(${payment.amountMinor}
  - (select coalesce(sum(${paymentAllocation.amountMinor}), 0) from ${paymentAllocation}
    where ${paymentAllocation.paymentId} = ${payment.id})
  + (select coalesce(sum(${refund.amountMinor}), 0) from ${payment} "refund"
    where ${refund.refundOfPaymentId} = ${payment.id}))`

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
export async function unusedPayments(clientId: string): Promise<{ id: string; unusedMinor: bigint }[]> {
  const { db } = practiceContext()
  const rows = await db
    .select({ id: payment.id, unused })
    .from(payment)
    .where(and(eq(payment.clientId, clientId), gt(unused, sql`0`)))
    .orderBy(asc(payment.occurredAt), asc(payment.id))
  return rows.map((row) => ({ id: row.id, unusedMinor: BigInt(row.unused) }))
}

/** An allocation and what of it still stands, after what was released of it. */
export type StandingAllocation = {
  id: string
  paymentId: string
  invoiceId: string
  number: string
  standingMinor: bigint
}

const released = alias(paymentAllocation, 'released')
const standing = sql<string>`(${paymentAllocation.amountMinor}
  + (select coalesce(sum(${released.amountMinor}), 0) from ${paymentAllocation} "released"
    where ${released.reversesAllocationId} = ${paymentAllocation.id}))`

/** The allocations of `which` that still stand, the newest invoice's first: the order a refund releases them in (#63). */
export async function standingAllocations(
  which: { clientId: string } | { paymentId: string } | { invoiceId: string },
): Promise<StandingAllocation[]> {
  const { db } = practiceContext()
  const of: SQL =
    'clientId' in which
      ? eq(invoice.clientId, which.clientId)
      : 'paymentId' in which
        ? eq(paymentAllocation.paymentId, which.paymentId)
        : eq(paymentAllocation.invoiceId, which.invoiceId)
  const rows = await db
    .select({
      id: paymentAllocation.id,
      paymentId: paymentAllocation.paymentId,
      invoiceId: paymentAllocation.invoiceId,
      number: invoice.number,
      standing,
    })
    .from(paymentAllocation)
    .innerJoin(invoice, eq(invoice.id, paymentAllocation.invoiceId))
    .where(and(of, isNull(paymentAllocation.reversesAllocationId), gt(standing, sql`0`)))
    .orderBy(desc(invoice.issuedAt), desc(invoice.id), desc(paymentAllocation.id))
  return rows.map(({ number, standing: left, ...row }) => {
    // Only an issued invoice is allocated to (assert_allocation()), and it has a number.
    if (number === null) throw new Error('an allocation to an invoice without its number')
    return { ...row, number, standingMinor: BigInt(left) }
  })
}

/** Release `amountMinor` of each allocation, which its payment then has back (#63). The caller holds the client. */
export async function release(allocations: readonly { of: StandingAllocation; amountMinor: bigint }[]): Promise<void> {
  if (allocations.length === 0) return
  const { db } = practiceContext()
  await db.insert(paymentAllocation).values(
    allocations.map(({ of, amountMinor }) => ({
      paymentId: of.paymentId,
      invoiceId: of.invoiceId,
      amountMinor: -amountMinor,
      reversesAllocationId: of.id,
    })),
  )
}

/** What was paid of a corrected invoice, by the draft in its place. */
type Held = { invoiceId: string; amountMinor: bigint }

/** What each payment settled of an invoice since corrected into a draft that is not issued yet, the oldest draft first. */
async function heldByPayment(clientId: string): Promise<Map<string, Held[]>> {
  const { db } = practiceContext()
  const draft = alias(invoice, 'draft')
  const rows = await db
    .select({
      paymentId: paymentAllocation.paymentId,
      invoiceId: draft.id,
      settled: sql<string>`sum(${paymentAllocation.amountMinor})`,
    })
    .from(invoice)
    .innerJoin(draft, and(eq(draft.id, invoice.replacedByInvoiceId), eq(draft.status, 'draft')))
    .innerJoin(paymentAllocation, eq(paymentAllocation.invoiceId, invoice.id))
    .where(and(eq(invoice.clientId, clientId), isNull(paymentAllocation.reversesAllocationId)))
    .groupBy(paymentAllocation.paymentId, draft.id)
    .orderBy(asc(draft.id))
  const byPayment = new Map<string, Held[]>()
  for (const { paymentId, invoiceId, settled } of rows)
    byPayment.set(paymentId, [...(byPayment.get(paymentId) ?? []), { invoiceId, amountMinor: BigInt(settled) }])
  return byPayment
}

/**
 * The payments something is left of, split into what is held for a correction's draft and what is free. What a refund
 * gave back of a payment is no longer there to hold, so no more is held than is left.
 */
async function leftOfPayments(clientId: string): Promise<{ id: string; freeMinor: bigint; held: Held[] }[]> {
  const heldBy = await heldByPayment(clientId)
  return (await unusedPayments(clientId)).map(({ id, unusedMinor }) => {
    let freeMinor = unusedMinor
    const held = (heldBy.get(id) ?? []).map(({ invoiceId, amountMinor }) => {
      const short = amountMinor > freeMinor
      const kept = short ? freeMinor : amountMinor
      freeMinor -= kept
      return { invoiceId, amountMinor: kept }
    })
    return { id, freeMinor, held }
  })
}

/** What a payment of this client would settle, and what is waiting to (one currency per practice today). */
export async function clientDebt(clientId: string): Promise<ClientDebt> {
  const left = await leftOfPayments(clientId)
  const held = new Map<string, bigint>()
  for (const { invoiceId, amountMinor } of left.flatMap((payment) => payment.held))
    if (amountMinor > 0n) held.set(invoiceId, (held.get(invoiceId) ?? 0n) + amountMinor)
  return {
    unpaid: await unpaidInvoices(clientId),
    prepaymentMinor: left.reduce((sum, { freeMinor }) => sum + freeMinor, 0n),
    held: [...held].map(([invoiceId, amountMinor]) => ({ invoiceId, amountMinor })),
    currency: 'AZN',
  }
}

/**
 * Settle the client's issued invoices with what is left of their payments, the oldest payment first: `firstInvoiceId`,
 * the one being paid or issued, when there is one, then the others from the oldest. What is held for a correction's
 * draft waits for its issue (#63). The caller holds the client.
 */
export async function settle(clientId: string, firstInvoiceId?: string): Promise<void> {
  const { db } = practiceContext()
  const unpaid = await unpaidInvoices(clientId)
  let owed = [
    ...unpaid.filter(({ invoiceId }) => invoiceId === firstInvoiceId),
    ...unpaid.filter(({ invoiceId }) => invoiceId !== firstInvoiceId),
  ].map(({ invoiceId, remainderMinor }) => ({ invoiceId, remainderMinor: Number(remainderMinor) }))
  for (const { id: paymentId, freeMinor } of await leftOfPayments(clientId)) {
    const { allocations, owed: rest } = allocatePayment(Number(freeMinor), owed)
    if (allocations.length === 0) continue
    await db
      .insert(paymentAllocation)
      .values(
        allocations.map(({ invoiceId, amountMinor }) => ({ paymentId, invoiceId, amountMinor: BigInt(amountMinor) })),
      )
    owed = rest
  }
}
