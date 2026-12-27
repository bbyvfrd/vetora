import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { location } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { inUse } from './places.js'
import { lot, stockLocation, stockMovement, stockTransfer } from './schema.js'

/**
 * Part of a batch written off or moved to another place (spec #68, "Write off", "Transfer"; #71; ADR 0013), in the
 * request's transaction and out of its location (IN-5). The lots are locked first, in one order, so what is read of
 * them still holds when the movements are written, and the same request sent twice at once finds itself (RX-3, IN-3). The database
 * holds the same rules whatever is asked (apply_stock_movement(), check_stock_transfer(), assert_transfer()).
 */

export type StockChangeOutcome =
  /** Saved now, or already by this same request (a retry). */
  | { status: 'saved' }
  /** The id is another change's. */
  | { status: 'taken' }
  /** The request's location has no such batch. */
  | { status: 'no-batch' }
  | { status: 'more-than-on-hand' }
  | { status: 'no-place' }
  | { status: 'same-place' }
  /** One of the two batches is set aside. */
  | { status: 'quarantined' }
  /** The place holds this batch with another expiry date. */
  | { status: 'expiry-differs' }

/** Take part of a batch out of stock for good, saying why; a batch set aside can be written off too. */
export async function writeOff(change: {
  id: string
  lotId: string
  quantity: number
  reason: string
}): Promise<StockChangeOutcome> {
  const { db, location: at } = practiceContext()
  const { id, lotId, quantity, reason } = change
  if (!(await lotHere(lotId))) return { status: 'no-batch' }
  const [batch] = await lockLots([lotId])
  const [before] = await db
    .select({
      lotId: stockMovement.lotId,
      kind: stockMovement.kind,
      quantityDelta: stockMovement.quantityDelta,
      reason: stockMovement.reason,
    })
    .from(stockMovement)
    .where(eq(stockMovement.id, id))
  if (before) {
    const same =
      before.lotId === lotId &&
      before.kind === 'write_off' &&
      before.quantityDelta === -quantity &&
      before.reason === reason
    return { status: same ? 'saved' : 'taken' }
  }
  if (!batch || batch.quantityOnHand < quantity) return { status: 'more-than-on-hand' }
  const written = await db
    .insert(stockMovement)
    .values({ id, locationId: at.id, lotId, quantityDelta: -quantity, kind: 'write_off', reason })
    .onConflictDoNothing({ target: stockMovement.id })
    .returning({ id: stockMovement.id })
  return { status: written.length > 0 ? 'saved' : 'taken' }
}

type Transfer = { id: string; lotId: string; placeId: string; quantity: number }

/** Move part of a batch to another place of this branch or of another: its series there is topped up, or made. */
export async function transferStock(change: Transfer): Promise<StockChangeOutcome> {
  const { db, location: at, actor } = practiceContext()
  const { id, lotId, placeId, quantity } = change
  const before = await sentBefore(change)
  if (before) return before
  const source = await lotHere(lotId)
  if (!source) return { status: 'no-batch' }
  const [place] = await db
    .select({ id: stockLocation.id, locationId: stockLocation.locationId })
    .from(stockLocation)
    .innerJoin(location, eq(location.id, stockLocation.locationId))
    .where(and(eq(stockLocation.id, placeId), inUse()))
  if (!place) return { status: 'no-place' }
  if (place.id === source.stockLocationId) return { status: 'same-place' }

  // Its columns are named, which Drizzle's insert would not do: a request may not write quantity_on_hand, even at its
  // default (table-classes.ts).
  await db.execute(sql`
    insert into ${lot} (product_id, lot_number, stock_location_id, expiry_on, received_at, supplier)
    select product_id, lot_number, ${place.id}, expiry_on, now(), supplier from ${lot} where id = ${lotId}
    on conflict (product_id, lot_number, stock_location_id) do nothing`)
  const [target] = await db
    .select({ id: lot.id })
    .from(lot)
    .where(
      and(eq(lot.productId, source.productId), eq(lot.lotNumber, source.lotNumber), eq(lot.stockLocationId, place.id)),
    )
  if (!target) throw new Error('the lot is missing after its insert')
  const locked = await lockLots([lotId, target.id])
  const from = locked.find((row) => row.id === lotId)
  const to = locked.find((row) => row.id === target.id)
  if (!from || !to) throw new Error('a lot is missing as it is locked')

  // Sent twice at once: the other one was saved while this one waited for the lots.
  const meanwhile = await sentBefore(change)
  if (meanwhile) return meanwhile
  if (from.status === 'quarantined' || to.status === 'quarantined') return { status: 'quarantined' }
  if (to.expiryOn !== from.expiryOn) return { status: 'expiry-differs' }
  if (from.quantityOnHand < quantity) return { status: 'more-than-on-hand' }
  const written = await db
    .insert(stockTransfer)
    .values({ id, locationId: at.id, fromLotId: from.id, toLotId: to.id, quantity, movedBy: actor.id })
    .onConflictDoNothing({ target: stockTransfer.id })
    .returning({ id: stockTransfer.id })
  if (written.length === 0) return { status: 'taken' }
  const movement = { kind: 'transfer' as const, stockTransferId: id }
  await db.insert(stockMovement).values([
    { ...movement, locationId: at.id, lotId: from.id, quantityDelta: -quantity },
    { ...movement, locationId: place.locationId, lotId: to.id, quantityDelta: quantity },
  ])
  return { status: 'saved' }
}

/** What a transfer's id already stands for: itself, sent again, or another; undefined for none yet. */
async function sentBefore({ id, lotId, placeId, quantity }: Transfer): Promise<StockChangeOutcome | undefined> {
  const { db } = practiceContext()
  const [stored] = await db
    .select({ lotId: stockTransfer.fromLotId, placeId: lot.stockLocationId, quantity: stockTransfer.quantity })
    .from(stockTransfer)
    .innerJoin(lot, eq(lot.id, stockTransfer.toLotId))
    .where(eq(stockTransfer.id, id))
  if (!stored) return undefined
  const same = stored.lotId === lotId && stored.placeId === placeId && stored.quantity === quantity
  return { status: same ? 'saved' : 'taken' }
}

/** The lot, when it is kept at the request's location. */
async function lotHere(lotId: string) {
  const { db, location: at } = practiceContext()
  const [found] = await db
    .select({
      productId: lot.productId,
      lotNumber: lot.lotNumber,
      stockLocationId: lot.stockLocationId,
    })
    .from(lot)
    .innerJoin(stockLocation, eq(stockLocation.id, lot.stockLocationId))
    .where(and(eq(lot.id, lotId), eq(stockLocation.locationId, at.id)))
  return found
}

/** Lock lots of one series until the request ends, always in the same order, and read them as they are then. */
async function lockLots(ids: string[]) {
  const { db } = practiceContext()
  return db
    .select({ id: lot.id, expiryOn: lot.expiryOn, status: lot.status, quantityOnHand: lot.quantityOnHand })
    .from(lot)
    .where(inArray(lot.id, ids))
    .orderBy(asc(lot.id))
    .for('no key update')
}
