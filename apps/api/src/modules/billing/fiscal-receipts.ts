import { and, eq, inArray, notExists } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { practiceContext } from '../../platform/request-context.js'
import { fiscalReceipt, payment } from './schema.js'

/**
 * The numbers of fiscal receipts (#62; docs/domain.md BL-4, OPEN-7; ADR 0012): the clinic's own cash register prints
 * the receipt, and vetora keeps its number beside the payment. A correction is a new row that replaces the current
 * one, so a payment's receipts are a chain with one end, and no row ever changes.
 */

/** A payment's receipt as it stands. */
export type Receipt = { id: string; number: string }

/** The current receipt of each payment, by the payment's id; one with none is not in the map. */
export async function currentReceipts(paymentIds: readonly string[]): Promise<Map<string, Receipt>> {
  if (paymentIds.length === 0) return new Map()
  const { db } = practiceContext()
  const later = alias(fiscalReceipt, 'later')
  const rows = await db
    .select({ id: fiscalReceipt.id, number: fiscalReceipt.number, paymentId: fiscalReceipt.paymentId })
    .from(fiscalReceipt)
    .where(
      and(
        inArray(fiscalReceipt.paymentId, [...paymentIds]),
        notExists(db.select({ id: later.id }).from(later).where(eq(later.replacesFiscalReceiptId, fiscalReceipt.id))),
      ),
    )
  return new Map(rows.map(({ paymentId, ...receipt }) => [paymentId, receipt]))
}

/**
 * Write a receipt of a payment, at the request's location, for the payment's own amount; false when the payment has
 * its first receipt already, or the one it replaces was replaced: the unique indexes keep the chain (schema.ts).
 */
async function insertReceipt(receipt: { id?: string; paymentId: string; number: string; replacesId: string | null }) {
  const { db, location } = practiceContext()
  const [paid] = await db
    .select({ amountMinor: payment.amountMinor, currency: payment.currency })
    .from(payment)
    .where(eq(payment.id, receipt.paymentId))
  if (!paid) throw new Error('a receipt of a payment that is not there')
  const inserted = await db
    .insert(fiscalReceipt)
    .values({
      id: receipt.id,
      locationId: location.id,
      paymentId: receipt.paymentId,
      number: receipt.number,
      ...paid,
      replacesFiscalReceiptId: receipt.replacesId,
    })
    .onConflictDoNothing()
    .returning({ id: fiscalReceipt.id })
  return inserted.length > 0
}

/** The receipt whose number was typed with the payment itself. */
export async function recordFirstReceipt(paymentId: string, number: string): Promise<void> {
  if (!(await insertReceipt({ paymentId, number, replacesId: null })))
    throw new Error('a payment just taken has a receipt')
}

export type ReceiptOutcome =
  /** Recorded now, or already recorded under this id (a retry): the receipt. */
  | { status: 'recorded' | 'existing'; receipt: Receipt }
  /** The receipt id names another receipt. */
  | { status: 'taken' }
  | { status: 'missing' }
  /** Someone else recorded or corrected the number since the person read it. */
  | { status: 'changed' }

type NewReceipt = { id: string; paymentId: string; number: string; replacesId: string | null }

/** What the receipt id already names, if anything: this same receipt, whose request came before, or another. */
async function receiptStored(input: NewReceipt): Promise<ReceiptOutcome | undefined> {
  const { db } = practiceContext()
  const [stored] = await db.select().from(fiscalReceipt).where(eq(fiscalReceipt.id, input.id))
  if (!stored) return undefined
  const same =
    stored.paymentId === input.paymentId &&
    stored.number === input.number &&
    stored.replacesFiscalReceiptId === input.replacesId
  return same ? { status: 'existing', receipt: { id: input.id, number: input.number } } : { status: 'taken' }
}

/**
 * Record a payment's fiscal receipt number, or correct the one that stands, which the person names as they read it.
 * Of two people who correct one number at once, the second is told that it changed.
 */
export async function recordReceipt(input: NewReceipt): Promise<ReceiptOutcome> {
  const { db } = practiceContext()
  const [paid] = await db.select({ id: payment.id }).from(payment).where(eq(payment.id, input.paymentId))
  if (!paid) return { status: 'missing' }
  const before = await receiptStored(input)
  if (before) return before
  const current = (await currentReceipts([input.paymentId])).get(input.paymentId)
  if ((current?.id ?? null) !== input.replacesId) return { status: 'changed' }
  if (await insertReceipt(input)) return { status: 'recorded', receipt: { id: input.id, number: input.number } }
  return (await receiptStored(input)) ?? { status: 'changed' }
}
