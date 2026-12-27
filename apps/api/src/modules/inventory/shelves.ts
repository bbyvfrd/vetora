import { asc, eq, gt, sql } from 'drizzle-orm'
import { practiceContext } from '../../platform/request-context.js'
import { goodsReceipt, goodsReceiptLine, lot, product, stockLocation } from './schema.js'

/**
 * Everything on the shelves of every branch and what it cost, for the owner's daily view (spec #113, ADR 0022): the
 * quantity of a lot, which is the sum of its movements (RX-3), at what a unit of it cost.
 */

/** A lot's product and number at any place: one moved there has no delivery of its own. */
const costLot = sql.identifier('cost_lot')
/** What is on hand of a lot at what a unit of it cost; multiplied first, since a unit's own cost may have no end. Null when no delivery of it says. */
const cost = sql`(
  select round(${lot.quantityOnHand} * ${goodsReceiptLine.costTotalMinor} / ${goodsReceiptLine.quantity})
  from ${goodsReceiptLine}
  join ${goodsReceipt} on ${goodsReceipt.id} = ${goodsReceiptLine.goodsReceiptId}
  join ${lot} ${costLot} on ${costLot}.id = ${goodsReceiptLine.lotId}
  where ${costLot}.product_id = ${lot.productId} and ${costLot}.lot_number = ${lot.lotNumber}
    and ${goodsReceiptLine.costTotalMinor} is not null
  order by ${goodsReceipt.receivedAt} desc, ${goodsReceiptLine.id} desc
  limit 1)`

/** The lots with something in them, the first to expire first; each cost is rounded, so that sums of them agree. */
export async function onShelves() {
  const { db } = practiceContext()
  const rows = await db
    .select({
      id: lot.id,
      number: lot.lotNumber,
      expiryOn: lot.expiryOn,
      onHand: lot.quantityOnHand,
      branchId: stockLocation.locationId,
      place: stockLocation.name,
      cost: sql<string | null>`${cost}`,
      product: {
        id: product.id,
        nameAz: product.nameAz,
        nameRu: product.nameRu,
        nameEn: product.nameEn,
        strength: product.strength,
        unit: product.stockUnit,
      },
    })
    .from(lot)
    .innerJoin(product, eq(product.id, lot.productId))
    .innerJoin(stockLocation, eq(stockLocation.id, lot.stockLocationId))
    .where(gt(lot.quantityOnHand, 0))
    .orderBy(asc(lot.expiryOn), asc(lot.id))
  return rows.map(({ cost, product: { nameAz, nameRu, nameEn, ...item }, ...batch }) => ({
    ...batch,
    product: { ...item, names: { az: nameAz, ru: nameRu, en: nameEn } },
    costMinor: cost === null ? null : BigInt(cost),
  }))
}
