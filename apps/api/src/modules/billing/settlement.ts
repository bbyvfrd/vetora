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
 * client is read before the lock: a visit's never changes, and naming a sale's (#76) moves the version on, which every
 * change is held to. Null when there is no such invoice, or it has no client: a sale to nobody named.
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
  /** Null for a correction's draft, which what was paid of the void invoice is held for (#63). */
  number: string | null
  standingMinor: bigint
}

const released = alias(paymentAllocation, 'released')
const standing = sql<string>`(${paymentAllocation.amountMinor}
  + (select coalesce(sum(${released.amountMinor}), 0) from ${paymentAllocation} "released"
    where ${released.reversesAllocationId} = ${paymentAllocation.id}))`

/**
 * The allocations of `which` that still stand, a correction's draft's first, then the newest invoice's: the order a
 * refund releases them in (#63).
 */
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
    .orderBy(sql`${invoice.issuedAt} desc nulls first`, desc(invoice.id), desc(paymentAllocation.id))
  return rows.map(({ standing: left, ...row }) => ({ ...row, standingMinor: BigInt(left) }))
}

/**
 * Release `amountMinor` of the allocations, each in full before the next, which their payments then have back (#63).
 * The caller holds the client. What each payment has back, by its id.
 */
export async function release(
  standing: readonly StandingAllocation[],
  amountMinor: bigint,
): Promise<Map<string, bigint>> {
  let left = amountMinor
  const taken = standing.flatMap(({ id, paymentId, invoiceId, standingMinor }) => {
    // Amounts are bigint, which Math.min does not take.
    // biome-ignore lint/complexity/useMathMinMax: bigint
    const part = left < standingMinor ? left : standingMinor
    if (part <= 0n) return []
    left -= part
    return [{ paymentId, invoiceId, amountMinor: -part, reversesAllocationId: id }]
  })
  const back = new Map<string, bigint>()
  if (taken.length === 0) return back
  const { db } = practiceContext()
  await db.insert(paymentAllocation).values(taken)
  for (const { paymentId, amountMinor: part } of taken) back.set(paymentId, (back.get(paymentId) ?? 0n) - part)
  return back
}

/** What of the allocations stands in all. */
export const standingInAll = (standing: readonly StandingAllocation[]) =>
  standing.reduce((sum, { standingMinor }) => sum + standingMinor, 0n)

/** What was paid of a corrected invoice, by the draft in its place, which it is allocated to already. */
type Held = { invoiceId: string; amountMinor: bigint }

async function heldForDrafts(clientId: string): Promise<Held[]> {
  const { db } = practiceContext()
  const total = sql<string>`sum(${paymentAllocation.amountMinor})`
  const rows = await db
    .select({ invoiceId: invoice.id, total })
    .from(invoice)
    .innerJoin(paymentAllocation, eq(paymentAllocation.invoiceId, invoice.id))
    .where(and(eq(invoice.clientId, clientId), eq(invoice.status, 'draft')))
    .groupBy(invoice.id)
    .having(gt(total, sql`0`))
    .orderBy(asc(invoice.id))
  return rows.map((row) => ({ invoiceId: row.invoiceId, amountMinor: BigInt(row.total) }))
}

/** What a payment of this client would settle, and what is waiting to (one currency per practice today). */
export async function clientDebt(clientId: string): Promise<ClientDebt> {
  const paid = await unusedPayments(clientId)
  return {
    unpaid: await unpaidInvoices(clientId),
    prepaymentMinor: paid.reduce((sum, { unusedMinor }) => sum + unusedMinor, 0n),
    held: await heldForDrafts(clientId),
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
