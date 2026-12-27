import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { DELIVERY_CURRENCY } from '../../platform/db/domains.js'
import { location } from '../../platform/db/platform-tables.js'
import { runInRequest } from '../../platform/db/run.js'
import { readPracticeToday } from '../../platform/practice-day.js'
import { practiceContext } from '../../platform/request-context.js'
import { type BatchProblem, type DeliveryLine, type DeliveryRefusal, type KnownId, writeDelivery } from './delivery.js'
import { Refused } from './entries.js'
import { goodsReceipt, goodsReceiptLine, lot, product, stockLocation } from './schema.js'

/**
 * The receiving screen's side of a delivery (spec #68, "Receiving"; #70): the places it can go to, and taking it in at
 * the request's location by whoever sends it (IN-1).
 */

/** The places stock is kept in, of every branch in use, by branch and name. */
export async function stockPlaces() {
  const { db, location: at } = practiceContext()
  return db
    .select({
      id: stockLocation.id,
      name: stockLocation.name,
      location: { id: location.id, name: location.name },
      here: sql<boolean>`${location.id} = ${at.id}`,
    })
    .from(stockLocation)
    .innerJoin(location, eq(location.id, stockLocation.locationId))
    .where(and(eq(stockLocation.active, true), eq(location.active, true)))
    .orderBy(asc(location.name), asc(stockLocation.name), asc(stockLocation.id))
}

export type NewDelivery = {
  id: string
  placeId: string
  supplier: string | null
  documentNumber: string | null
  lines: Omit<DeliveryLine, 'currency'>[]
}

export type DeliveryOutcome =
  /** Taken in now, or already by this same delivery (a retry). */
  | { status: 'received' }
  /** The id is another delivery's: an earlier try that was saved, with something else in it. */
  | { status: 'taken' }
  /** The request's location has no such place in use. */
  | { status: 'no-place' }
  | { status: 'already-received' }
  | { status: 'line-refused'; line: number; problem: BatchProblem | 'unknown-product' | 'expired' }

/** Take a delivery in, in the request's transaction, which any outcome but the first rolls back. */
export async function receiveDelivery(delivery: NewDelivery): Promise<DeliveryOutcome> {
  const { db, location: at, actor } = practiceContext()
  const before = await sentBefore(delivery)
  if (before) return before
  const [place] = await db
    .select({ id: stockLocation.id, locationId: stockLocation.locationId })
    .from(stockLocation)
    .where(
      and(eq(stockLocation.id, delivery.placeId), eq(stockLocation.locationId, at.id), eq(stockLocation.active, true)),
    )
  if (!place) return { status: 'no-place' }

  const today = await readPracticeToday()
  const known = await db
    .select({ id: product.id })
    .from(product)
    .where(
      and(
        inArray(
          product.id,
          delivery.lines.map(({ productId }) => productId),
        ),
        eq(product.active, true),
      ),
    )
  const inUse = new Set(known.map(({ id }) => id))
  for (const [line, { productId, expiryOn }] of delivery.lines.entries()) {
    if (!inUse.has(productId)) return { status: 'line-refused', line, problem: 'unknown-product' }
    if (expiryOn < today) return { status: 'line-refused', line, problem: 'expired' }
  }
  try {
    await writeDelivery(runInRequest(db), {
      ...delivery,
      place,
      receivedBy: actor.id,
      lines: delivery.lines.map((line) => ({ ...line, currency: DELIVERY_CURRENCY })),
    })
  } catch (error) {
    if (!(error instanceof Refused)) throw error
    const refusal = error.outcome as DeliveryRefusal | KnownId
    if (refusal.status !== 'known-id') return refusal
    // Sent twice at once: the other one was saved while this one waited for it.
    return (await sentBefore(delivery)) ?? { status: 'taken' }
  }
  return { status: 'received' }
}

/** What a delivery's id already stands for: itself, sent again, or another; undefined for none yet. */
async function sentBefore(delivery: NewDelivery): Promise<{ status: 'received' | 'taken' } | undefined> {
  const stored = await storedDelivery(delivery.id)
  return stored && { status: isSame(stored, delivery) ? 'received' : 'taken' }
}

/** The delivery with this id as it was taken in, its lines in the order they were sent. */
async function storedDelivery(id: string): Promise<Omit<NewDelivery, 'id'> | undefined> {
  const { db } = practiceContext()
  const rows = await db
    .select({
      supplier: goodsReceipt.supplier,
      documentNumber: goodsReceipt.documentNumber,
      placeId: lot.stockLocationId,
      productId: goodsReceiptLine.productId,
      lotNumber: lot.lotNumber,
      expiryOn: lot.expiryOn,
      quantity: goodsReceiptLine.quantity,
      costTotalMinor: goodsReceiptLine.costTotalMinor,
    })
    .from(goodsReceipt)
    .innerJoin(goodsReceiptLine, eq(goodsReceiptLine.goodsReceiptId, goodsReceipt.id))
    .innerJoin(lot, eq(lot.id, goodsReceiptLine.lotId))
    .where(eq(goodsReceipt.id, id))
    .orderBy(asc(goodsReceiptLine.id))
  const [first] = rows
  if (!first) return undefined
  const { supplier, documentNumber, placeId } = first
  return {
    supplier,
    documentNumber,
    placeId,
    lines: rows.map(({ supplier: _, documentNumber: __, placeId: ___, ...line }) => line),
  }
}

/** Whether a delivery was sent again as it was. */
function isSame(stored: Omit<NewDelivery, 'id'>, sent: NewDelivery): boolean {
  const text = ({ placeId, supplier, documentNumber, lines }: Omit<NewDelivery, 'id'>) =>
    JSON.stringify([
      placeId,
      supplier,
      documentNumber,
      lines.map((line) => [
        line.productId,
        line.lotNumber,
        line.expiryOn,
        line.quantity,
        line.costTotalMinor?.toString() ?? null,
      ]),
    ])
  return text(stored) === text(sent)
}
