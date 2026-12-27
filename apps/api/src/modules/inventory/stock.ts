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

/** Whether a lot can be taken from: active, something in it, and not past its last day where the practice is (RX-1). */
export const isUsable = () =>
  and(eq(lot.status, 'active'), gt(lot.quantityOnHand, 0), gte(lot.expiryOn, practiceToday()))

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
    .where(and(eq(lot.productId, productId), eq(stockLocation.locationId, location.id), isUsable()))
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

/** What takes a medicine out of stock and charges for it: a prescription's dispense, or something given in the room. */
export type MedicineAct = { kind: 'dispense' | 'administration'; id: string }

/** The one reference a row that an act causes has to it, on its stock movement and on its invoice line alike. */
export const referenceTo = ({ kind, id }: MedicineAct) =>
  kind === 'dispense' ? { dispenseEventId: id } : { administrationId: id }

/** Take what an act used out of its lot (RX-3); the database lowers the lot's balance with it. */
export async function moveOut(act: MedicineAct, taken: { lotId: string; quantity: number }): Promise<void> {
  const { db, location } = practiceContext()
  await db.insert(stockMovement).values({
    locationId: location.id,
    lotId: taken.lotId,
    quantityDelta: -taken.quantity,
    kind: act.kind,
    ...referenceTo(act),
  })
}
