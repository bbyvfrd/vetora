import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { CurrencyCode } from '../../platform/db/domains.js'
import { practiceDayOf, staffMember } from '../../platform/db/platform-tables.js'
import { readPracticeToday } from '../../platform/practice-day.js'
import { practiceContext } from '../../platform/request-context.js'
import { currentReceipts, type Receipt } from './fiscal-receipts.js'
import { type InvoiceView, written } from './invoices.js'
import { type PaymentMethod, writePayment } from './payments.js'
import { invoice, invoiceLine, payment, paymentAllocation } from './schema.js'
import { holdClientOf, release, settle, standingAllocations, standingInAll } from './settlement.js'

/**
 * Sales over the counter (spec #75; BL-1, ADR 0014): an invoice with no visit, which the invoice's own functions write. Here
 * is what only a sale has: the day's list, the payments of one, money given back while one to nobody named is
 * corrected, and one cancelled (#77).
 */

export type Sale = {
  id: string
  status: 'draft' | 'issued'
  number: string | null
  /** When it was issued, or started. */
  at: Date
  by: { id: string; displayName: string }
  clientId: string | null
  items: { az: string | null; ru: string | null; en: string | null }[]
  currency: CurrencyCode
  totalMinor: bigint
  remainderMinor: bigint
}

/**
 * The sales issued at the request's location on a day, today when none is named, the newest first, and before them the
 * drafts of any day. A corrected one is left out: the one in its place stands for it.
 */
export async function salesOf(named?: string): Promise<{ day: string; sales: Sale[] }> {
  const { db, location } = practiceContext()
  const day = named ?? (await readPracticeToday())
  const rows = await db
    .select({
      id: invoice.id,
      status: invoice.status,
      number: invoice.number,
      issuedAt: invoice.issuedAt,
      createdAt: invoice.createdAt,
      by: { id: staffMember.id, displayName: staffMember.displayName },
      clientId: invoice.clientId,
      currency: invoice.currency,
      paid: sql<string>`(select coalesce(sum(${paymentAllocation.amountMinor}), 0) from ${paymentAllocation}
        where ${paymentAllocation.invoiceId} = ${invoice.id})`,
    })
    .from(invoice)
    .innerJoin(staffMember, eq(staffMember.id, invoice.createdBy))
    .where(
      and(
        isNull(invoice.encounterId),
        eq(invoice.locationId, location.id),
        or(
          eq(invoice.status, 'draft'),
          and(eq(invoice.status, 'issued'), eq(practiceDayOf(sql`${invoice.issuedAt}`), day)),
        ),
      ),
    )
    .orderBy(sql`${invoice.issuedAt} desc nulls first`, desc(invoice.id))
  const lines = await linesOf(rows.map(({ id }) => id))
  return {
    day,
    sales: rows.map(({ issuedAt, createdAt, paid, ...row }) => {
      const own = lines.filter(({ invoiceId }) => invoiceId === row.id)
      const totalMinor = own.reduce((sum, line) => sum + line.totalMinor, 0n)
      return {
        ...row,
        status: row.status === 'draft' ? 'draft' : 'issued',
        at: issuedAt ?? createdAt,
        items: own.map(({ az, ru, en }) => ({ az, ru, en })),
        totalMinor,
        remainderMinor: totalMinor - BigInt(paid),
      }
    }),
  }
}

async function linesOf(invoiceIds: readonly string[]) {
  if (invoiceIds.length === 0) return []
  const { db } = practiceContext()
  return db
    .select({
      invoiceId: invoiceLine.invoiceId,
      az: invoiceLine.descriptionAz,
      ru: invoiceLine.descriptionRu,
      en: invoiceLine.descriptionEn,
      totalMinor: invoiceLine.totalMinor,
    })
    .from(invoiceLine)
    .where(and(inArray(invoiceLine.invoiceId, [...invoiceIds]), isNull(invoiceLine.removedAt)))
    .orderBy(asc(invoiceLine.sort), asc(invoiceLine.id))
}

/** A payment as the invoice it settles shows it. */
export type InvoicePayment = {
  id: string
  occurredAt: Date
  method: PaymentMethod
  /** What of it pays this invoice. */
  amountMinor: bigint
  receivedBy: { id: string; displayName: string }
  fiscalReceipt: Receipt | null
}

/** The payments that settle an invoice, or are held for it while it corrects one, the newest first. */
export async function invoicePayments(invoiceId: string): Promise<InvoicePayment[]> {
  const { db } = practiceContext()
  const standing = await standingAllocations({ invoiceId })
  const ids = [...new Set(standing.map(({ paymentId }) => paymentId))]
  if (ids.length === 0) return []
  const rows = await db
    .select({
      id: payment.id,
      occurredAt: payment.occurredAt,
      method: payment.method,
      receivedBy: { id: staffMember.id, displayName: staffMember.displayName },
    })
    .from(payment)
    .innerJoin(staffMember, eq(staffMember.id, payment.receivedBy))
    .where(inArray(payment.id, ids))
    .orderBy(desc(payment.occurredAt), desc(payment.id))
  const receipts = await currentReceipts(ids)
  return rows.map((row) => ({
    ...row,
    amountMinor: standingInAll(standing.filter(({ paymentId }) => paymentId === row.id)),
    fiscalReceipt: receipts.get(row.id) ?? null,
  }))
}

export type SaleRefundOutcome =
  /** Given back now, or already under this id (a retry): the sale as it now stands. */
  | { status: 'refunded'; invoice: InvoiceView }
  /** The refund id names another payment, or this money given back in another way. */
  | { status: 'taken' }
  | { status: 'missing' }
  /** It is not a draft to nobody named: it is corrected first, or its client's payment is refunded. */
  | { status: 'not-held' }
  /** More than what is held for it. */
  | { status: 'above' }

/**
 * Give back money held for a sale to nobody named, while it corrects another (#77): its payments, the newest first,
 * each by a refund of its own. The first carries the request's id, by which a retry is known.
 */
export async function refundSale(input: {
  invoiceId: string
  id: string
  amountMinor: bigint
  method: PaymentMethod
  reason: string
}): Promise<SaleRefundOutcome> {
  const { db } = practiceContext()
  const { invoiceId, method, reason } = input
  const [row] = await db.select().from(invoice).where(eq(invoice.id, invoiceId)).for('update')
  if (!row || row.status === 'discarded') return { status: 'missing' }
  const [stored] = await db.select().from(payment).where(eq(payment.id, input.id))
  if (stored) {
    const same =
      stored.method === method && stored.note === reason && (await givenBack(input.id, invoiceId)) === input.amountMinor
    return same ? { status: 'refunded', invoice: await written(invoiceId) } : { status: 'taken' }
  }
  if (row.clientId || row.status !== 'draft') return { status: 'not-held' }
  const held = await standingAllocations({ invoiceId })
  if (standingInAll(held) < input.amountMinor) return { status: 'above' }

  const released = await release(held, input.amountMinor)
  for (const [index, [paymentId, amountMinor]] of [...released].entries()) {
    const refunded = await writePayment({
      ...(index === 0 ? { id: input.id } : {}),
      clientId: null,
      method,
      amountMinor: -amountMinor,
      currency: row.currency,
      refundOfPaymentId: paymentId,
      note: reason,
    })
    if (!refunded) return { status: 'taken' }
  }
  return { status: 'refunded', invoice: await written(invoiceId) }
}

/** What the refund of this id gave back of an invoice's payments, over all it wrote: they share its transaction's moment. */
async function givenBack(id: string, invoiceId: string): Promise<bigint> {
  const { db } = practiceContext()
  const first = alias(payment, 'first')
  const [row] = await db
    .select({ total: sql<string>`coalesce(-sum(${payment.amountMinor}), 0)` })
    .from(payment)
    .innerJoin(first, and(eq(first.id, id), eq(first.createdAt, payment.createdAt)))
    .where(
      inArray(
        payment.refundOfPaymentId,
        db
          .select({ id: paymentAllocation.paymentId })
          .from(paymentAllocation)
          .where(eq(paymentAllocation.invoiceId, invoiceId)),
      ),
    )
  return BigInt(row?.total ?? 0)
}

export type DiscardOutcome =
  /** Cancelled now, or already (a retry). */
  | { status: 'discarded' }
  | { status: 'missing' }
  | { status: 'stale' }
  /** An issued one is corrected, and a visit's is cancelled with its visit. */
  | { status: 'fixed' }
  /** What was paid of it is refunded first. */
  | { status: 'paid' }

/**
 * Cancel a sale that was never issued, or whose goods all came back (#77). What was paid of the one it corrects is its
 * client's again, a Prepayment; with nobody named it is refunded before.
 */
export async function discardSale(invoiceId: string, version: number): Promise<DiscardOutcome> {
  const { db } = practiceContext()
  const clientId = await holdClientOf(invoiceId)
  const [row] = await db.select().from(invoice).where(eq(invoice.id, invoiceId)).for('update')
  if (!row) return { status: 'missing' }
  if (row.status === 'discarded') return { status: 'discarded' }
  if (row.version !== version) return { status: 'stale' }
  if (row.encounterId || row.status !== 'draft') return { status: 'fixed' }
  const held = await standingAllocations({ invoiceId })
  if (held.length > 0 && !clientId) return { status: 'paid' }
  await release(held, standingInAll(held))
  await db.update(invoice).set({ status: 'discarded' }).where(eq(invoice.id, invoiceId))
  if (clientId) await settle(clientId)
  return { status: 'discarded' }
}
