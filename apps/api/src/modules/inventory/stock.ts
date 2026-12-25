import { and, asc, eq, gt, gte, inArray, sql } from 'drizzle-orm'
import { practiceToday } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { lot, stockLocation, stockMovement } from './schema.js'

/**
 * Stock as a request reads and moves it (spec #41, "Dispensing, giving and the invoice"; #45), in the request's
 * transaction at the request's location (IN-5). Which lots can be used is read here for the person to choose from; the
 * database holds the same rule whatever is chosen (require_usable_lot()), and a balance above zero
 * (apply_stock_movement(), RX-3).
 */

/** A lot a product can be taken from now. */
export type UsableLot = {
  id: string
  number: string
  /** `YYYY-MM-DD`, the last day it may be used. */
  expiryOn: string
  onHand: number
  /** Where in the location it is kept; null when the location has only one place. */
  stockLocation: string | null
}

/**
 * The lots of a product with stock at the request's location, earliest expiry first (RX-1; stories 41 and 42): active,
 * and not past their expiry today where the practice is.
 */
export async function usableLots(productId: string): Promise<UsableLot[]> {
  const { db, location } = practiceContext()
  const places = db
    .select({ count: sql`count(*)` })
    .from(stockLocation)
    .where(eq(stockLocation.locationId, location.id))
  return db
    .select({
      id: lot.id,
      number: lot.lotNumber,
      expiryOn: lot.expiryOn,
      onHand: lot.quantityOnHand,
      stockLocation: sql<string | null>`case when (${places}) > 1 then ${stockLocation.name} end`,
    })
    .from(lot)
    .innerJoin(stockLocation, eq(stockLocation.id, lot.stockLocationId))
    .where(
      and(
        eq(lot.productId, productId),
        eq(stockLocation.locationId, location.id),
        eq(lot.status, 'active'),
        gt(lot.quantityOnHand, 0),
        gte(lot.expiryOn, practiceToday()),
      ),
    )
    .orderBy(asc(lot.expiryOn), asc(lot.receivedAt), asc(lot.id))
}

/** The number and the expiry of lots by id, whatever has become of them: what an invoice's lines name. */
export async function batchesById(ids: readonly string[]) {
  const { db } = practiceContext()
  const rows =
    ids.length === 0
      ? []
      : await db
          .select({ id: lot.id, number: lot.lotNumber, expiryOn: lot.expiryOn })
          .from(lot)
          .where(inArray(lot.id, [...ids]))
  return new Map(rows.map(({ id, ...batch }) => [id, batch]))
}

/** Take what a dispense handed over out of its lot (RX-3); the database lowers the lot's balance with it. */
export async function moveDispensed(dispense: { id: string; lotId: string; quantity: number }): Promise<void> {
  const { db, location } = practiceContext()
  await db.insert(stockMovement).values({
    locationId: location.id,
    lotId: dispense.lotId,
    quantityDelta: -dispense.quantity,
    kind: 'dispense',
    dispenseEventId: dispense.id,
  })
}
