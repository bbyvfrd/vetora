import { and, asc, desc, eq, gt, or, sql } from 'drizzle-orm'
import { practiceToday, staffMember } from '../../platform/db/platform-tables.js'
import { readPracticeToday } from '../../platform/practice-day.js'
import { practiceContext } from '../../platform/request-context.js'
import { goodsReceipt, goodsReceiptLine, lot, product, stockLocation, stockMovement } from './schema.js'
import { isUsable } from './stock.js'

/**
 * The stock of the request's location as it is read (spec #68, "Reading"; #69): each product with what can be used of
 * it, and one product's batches and movements. What can be
 * used is what a dispense may take (isUsable()).
 */

const asProduct = {
  id: product.id,
  nameAz: product.nameAz,
  nameRu: product.nameRu,
  nameEn: product.nameEn,
  kind: product.kind,
  strength: product.strength,
  unit: product.stockUnit,
  isControlled: product.isControlled,
  minimum: product.minStock,
  active: product.active,
}

const asOnHand = {
  usable: sql`coalesce(sum(${lot.quantityOnHand}) filter (where ${isUsable()}), 0)`.mapWith(Number),
  expired: sql`coalesce(sum(${lot.quantityOnHand}) filter (where ${lot.expiryOn} < ${practiceToday()}), 0)`.mapWith(
    Number,
  ),
  nearestExpiry: sql<string | null>`min(${lot.expiryOn}) filter (where ${isUsable()})::text`,
}

/** Products with what is on hand of them at the request's location: `only` one, or all in use and all with some left. */
async function productsOnHand(only?: string) {
  const { db, location } = practiceContext()
  const here = db
    .$with('here')
    .as(db.select({ id: stockLocation.id }).from(stockLocation).where(eq(stockLocation.locationId, location.id)))
  const rows = await db
    .with(here)
    .select({ product: asProduct, ...asOnHand })
    .from(product)
    .leftJoin(lot, and(eq(lot.productId, product.id), sql`${lot.stockLocationId} in (select id from ${here})`))
    .where(only === undefined ? undefined : eq(product.id, only))
    .groupBy(product.id)
    .having(only === undefined ? or(eq(product.active, true), gt(sql`sum(${lot.quantityOnHand})`, 0)) : undefined)
    .orderBy(asc(product.id))
  return rows.map(({ product: { nameAz, nameRu, nameEn, ...row }, ...onHand }) => ({
    ...row,
    names: { az: nameAz, ru: nameRu, en: nameEn },
    onHand,
  }))
}

/** Every product with its stock at the request's location. */
export const stockList = async () => ({ today: await readPracticeToday(), products: await productsOnHand() })

/** One product's stock at the request's location, in use or not, with its last movements, `shown` at most; undefined when there is no such product. */
export async function productStock(productId: string, shown: number) {
  const { db, location } = practiceContext()
  const [found] = await productsOnHand(productId)
  if (!found) return undefined
  const { onHand, ...row } = found
  const batches = await db
    .select({
      id: lot.id,
      number: lot.lotNumber,
      expiryOn: lot.expiryOn,
      onHand: lot.quantityOnHand,
      place: { id: stockLocation.id, name: stockLocation.name },
      quarantined: sql<boolean>`${lot.status} = 'quarantined'`,
    })
    .from(lot)
    .innerJoin(stockLocation, eq(stockLocation.id, lot.stockLocationId))
    .where(and(eq(lot.productId, productId), eq(stockLocation.locationId, location.id), gt(lot.quantityOnHand, 0)))
    .orderBy(asc(lot.expiryOn), asc(lot.receivedAt), asc(lot.id))
  const movements = await db
    .select({
      id: stockMovement.id,
      kind: stockMovement.kind,
      occurredAt: stockMovement.occurredAt,
      quantity: stockMovement.quantityDelta,
      batch: { number: lot.lotNumber, expiryOn: lot.expiryOn },
      place: stockLocation.name,
      by: { id: staffMember.id, displayName: staffMember.displayName },
      reason: stockMovement.reason,
      delivery: {
        id: goodsReceipt.id,
        supplier: goodsReceipt.supplier,
        documentNumber: goodsReceipt.documentNumber,
      },
    })
    .from(stockMovement)
    .innerJoin(lot, eq(lot.id, stockMovement.lotId))
    .innerJoin(stockLocation, eq(stockLocation.id, lot.stockLocationId))
    .leftJoin(staffMember, eq(staffMember.id, stockMovement.createdBy))
    .leftJoin(goodsReceiptLine, eq(goodsReceiptLine.id, stockMovement.goodsReceiptLineId))
    .leftJoin(goodsReceipt, eq(goodsReceipt.id, goodsReceiptLine.goodsReceiptId))
    .where(and(eq(lot.productId, productId), eq(stockMovement.locationId, location.id)))
    .orderBy(desc(stockMovement.occurredAt), desc(stockMovement.id))
    .limit(shown + 1)
  return {
    today: await readPracticeToday(),
    product: row,
    onHand,
    batches,
    movements: movements.slice(0, shown),
    more: movements.length > shown,
  }
}
