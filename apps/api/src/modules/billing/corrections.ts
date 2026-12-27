import { and, asc, eq, isNull } from 'drizzle-orm'
import { practiceContext } from '../../platform/request-context.js'
import { returnSold } from '../inventory/index.js'
import { type InvoiceView, soldLines, written } from './invoices.js'
import { invoice, invoiceLine, ledgerEntry, paymentAllocation } from './schema.js'
import { holdClientOf, release, standingAllocations, standingInAll } from './settlement.js'

/**
 * Correct an issued invoice (#63; spec #59, stories 13 and 14; ADR 0012; BL-6, RX-3), in the request's transaction: the
 * invoice turns void with why, its charge is reversed, what was paid of it goes back to the client, and a draft takes
 * its place at the visit with the same lines and discounts, the medicines' included, since they have left the stock.
 * What it sold goes back to stock, and is taken again when the draft is issued (#77, ADR 0014).
 * What was paid of it is allocated to that draft at once, so nothing else the client owes takes it (settlement.ts). Nothing of the old invoice is changed or deleted, and the
 * database refuses at commit a void that lacks any of this (vetora.incomplete_void).
 */

export type CorrectionOutcome =
  /** Corrected now, or already into this same draft (a retry): the invoice in its place. */
  | { status: 'corrected'; invoice: InvoiceView }
  | { status: 'missing' }
  /** Another change came first: the version is stale. */
  | { status: 'stale' }
  /** A draft is edited, not corrected. */
  | { status: 'draft' }
  /** The new invoice's id names another. */
  | { status: 'taken' }

export async function correctInvoice(input: {
  invoiceId: string
  version: number
  /** The draft that takes its place. */
  id: string
  reason: string
}): Promise<CorrectionOutcome> {
  const { db } = practiceContext()
  await holdClientOf(input.invoiceId)
  const [row] = await db.select().from(invoice).where(eq(invoice.id, input.invoiceId)).for('update')
  if (!row || row.status === 'discarded') return { status: 'missing' }
  if (row.status === 'void' && row.replacedByInvoiceId === input.id)
    return { status: 'corrected', invoice: await written(input.id) }
  if (row.version !== input.version) return { status: 'stale' }
  if (row.status !== 'issued') return { status: 'draft' }

  await db
    .update(invoice)
    .set({ status: 'void', voidReason: input.reason, replacedByInvoiceId: input.id })
    .where(eq(invoice.id, row.id))
  await reverseCharge(row.id)
  const sold = await soldLines(row.id)
  await returnSold(
    row.locationId,
    sold.map(({ lineId }) => lineId),
  )
  const paid = await standingAllocations({ invoiceId: row.id })
  await release(paid, standingInAll(paid))

  const opened = await db
    .insert(invoice)
    .values({
      id: input.id,
      locationId: row.locationId,
      clientId: row.clientId,
      patientId: row.patientId,
      encounterId: row.encounterId,
      currency: row.currency,
      discountPercent: row.discountPercent,
      discountMinor: row.discountMinor,
      discountReason: row.discountReason,
    })
    .onConflictDoNothing({ target: invoice.id })
    .returning({ id: invoice.id })
  if (opened.length === 0) return { status: 'taken' }
  await carryLines(row.id, input.id)
  if (paid.length > 0)
    await db
      .insert(paymentAllocation)
      .values(
        paid.map(({ paymentId, standingMinor }) => ({ paymentId, invoiceId: input.id, amountMinor: standingMinor })),
      )
  return { status: 'corrected', invoice: await written(input.id) }
}

/** The charge of a void invoice, taken back in full. */
async function reverseCharge(invoiceId: string): Promise<void> {
  const { db } = practiceContext()
  const [charge] = await db
    .select()
    .from(ledgerEntry)
    .where(and(eq(ledgerEntry.invoiceId, invoiceId), eq(ledgerEntry.kind, 'charge')))
  // assert_invoice() keeps an issued invoice to its one charge.
  if (!charge) throw new Error('an issued invoice without its charge')
  await db.insert(ledgerEntry).values({
    clientId: charge.clientId,
    kind: 'charge_reversal',
    amountMinor: -charge.amountMinor,
    currency: charge.currency,
    invoiceId,
  })
}

/** The live lines as they were issued, on the draft in their invoice's place: the same prices, discounts and medicines. */
async function carryLines(fromId: string, toId: string): Promise<void> {
  const { db } = practiceContext()
  const lines = await db
    .select()
    .from(invoiceLine)
    .where(and(eq(invoiceLine.invoiceId, fromId), isNull(invoiceLine.removedAt)))
    .orderBy(asc(invoiceLine.sort), asc(invoiceLine.id))
  await db.insert(invoiceLine).values(
    lines.map(({ id: _id, createdAt, createdBy, updatedAt, updatedBy, version, ...line }) => ({
      ...line,
      invoiceId: toId,
    })),
  )
}
