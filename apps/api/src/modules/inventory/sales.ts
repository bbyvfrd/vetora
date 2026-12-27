import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { practiceContext } from '../../platform/request-context.js'
import { chargedNames } from './products.js'
import { lot, product, stockLocation, stockMovement } from './schema.js'
import { isUsable } from './stock.js'

/**
 * What is sold without a prescription, over the counter or on a visit's invoice (spec #75; ADR 0014), in the request's
 * transaction: the products, and the stock an invoice's sale lines take when it is issued and give back when it is
 * corrected. A line names no lot: the first to expire go first, over every place of the invoice's location. The
 * database holds what this code does (check_sale(), assert_sale(), apply_stock_movement()).
 */

/** The products in use, with their price and what can be sold of them at the request's location. */
export async function saleProducts() {
  const { db, location } = practiceContext()
  const here = db
    .$with('here')
    .as(db.select({ id: stockLocation.id }).from(stockLocation).where(eq(stockLocation.locationId, location.id)))
  return db
    .with(here)
    .select({
      id: product.id,
      names: { az: product.nameAz, ru: product.nameRu, en: product.nameEn },
      strength: product.strength,
      unit: product.stockUnit,
      priceMinor: product.currentPriceMinor,
      currency: product.currency,
      onHand: sql`coalesce(sum(${lot.quantityOnHand}) filter (where ${isUsable()}), 0)`.mapWith(Number),
      needsPrescription: product.requiresPrescription,
    })
    .from(product)
    .leftJoin(lot, and(eq(lot.productId, product.id), sql`${lot.stockLocationId} in (select id from ${here})`))
    .where(eq(product.active, true))
    .groupBy(product.id)
    .orderBy(asc(product.id))
}

/** A product about to be sold, with its names as charged and its price now; why not, when it cannot be. */
export async function productForSale(id: string) {
  const { db } = practiceContext()
  const [row] = await db
    .select()
    .from(product)
    .where(and(eq(product.id, id), eq(product.active, true)))
  if (!row) return 'no-product'
  if (row.requiresPrescription) return 'needs-prescription'
  return { id: row.id, names: chargedNames(row), priceMinor: row.currentPriceMinor, currency: row.currency }
}

/** What an invoice line sells, in the product's stock unit. */
export type Sold = { lineId: string; productId: string; quantity: number }

/** Quantities are kept to a thousandth (contracts' `Quantity`), so they are added up in thousandths, exactly. */
const thousandths = (quantity: number) => Math.round(quantity * 1000)

/**
 * Take what an invoice's lines sell out of stock at its location, and answer the lines there is not enough for, when
 * nothing is taken (IN-3). `kept` are the lines of the invoice this one corrects (`shelfOf()`).
 */
export async function takeSold(locationId: string, lines: readonly Sold[], kept: readonly string[]): Promise<string[]> {
  if (lines.length === 0) return []
  const { db } = practiceContext()
  const lots = await lotsOf(
    locationId,
    lines.map(({ productId }) => productId),
    'lock',
  )
  const shelf = shelfOf(lots, await movedBy(kept))
  const short: string[] = []
  const taken: { lineId: string; lotId: string; part: number }[] = []
  for (const { lineId, productId, quantity } of lines) {
    let wanted = thousandths(quantity)
    for (const from of shelf.filter((row) => row.productId === productId)) {
      const part = Math.min(wanted, from.left)
      if (part === 0) continue
      from.left -= part
      wanted -= part
      // One movement of a lot for a line, also when part of it was kept and the rest is from the shelf.
      const same = taken.find((item) => item.lineId === lineId && item.lotId === from.id)
      if (same) same.part += part
      else taken.push({ lineId, lotId: from.id, part })
    }
    if (wanted > 0) short.push(lineId)
  }
  if (short.length > 0) return short
  await db.insert(stockMovement).values(
    taken.map(({ lineId, lotId, part }) => ({
      locationId,
      lotId,
      quantityDelta: -part / 1000,
      kind: 'sale' as const,
      invoiceLineId: lineId,
    })),
  )
  return []
}

/** What a draft could take of each product as things stand, by the rule `takeSold()` takes by. */
export async function availableForSale(
  locationId: string,
  productIds: readonly string[],
  kept: readonly string[],
): Promise<Map<string, number>> {
  if (productIds.length === 0) return new Map()
  const inAll = new Map(productIds.map((id) => [id, 0]))
  for (const { productId, left } of shelfOf(await lotsOf(locationId, productIds), await movedBy(kept))) {
    inAll.set(productId, (inAll.get(productId) ?? 0) + left)
  }
  return new Map([...inAll].map(([id, left]) => [id, left / 1000]))
}

/** Give back to its lots what a voided invoice's lines took of them. */
export async function returnSold(locationId: string, lineIds: readonly string[]): Promise<void> {
  const taken = await movedBy(lineIds)
  if (taken.length === 0) return
  const { db } = practiceContext()
  await lotsOf(
    locationId,
    taken.map(({ productId }) => productId),
    'lock',
  )
  await db.insert(stockMovement).values(
    taken.map(({ lineId, lotId, quantity }) => ({
      locationId,
      lotId,
      quantityDelta: -quantity,
      kind: 'return' as const,
      invoiceLineId: lineId,
    })),
  )
}

/** The batches each line was sold from, the first to expire first; a void invoice's as it was issued. */
export async function batchesSold(lineIds: readonly string[]) {
  const byLine = new Map<string, { number: string; expiryOn: string }[]>()
  for (const { lineId, kind, number, expiryOn } of await movedBy(lineIds)) {
    if (kind === 'sale') byLine.set(lineId, [...(byLine.get(lineId) ?? []), { number, expiryOn }])
  }
  return byLine
}

/** The movements of invoice lines, with the lot of each. */
async function movedBy(lineIds: readonly string[]) {
  if (lineIds.length === 0) return []
  const { db } = practiceContext()
  const rows = await db
    .select({
      lineId: stockMovement.invoiceLineId,
      kind: stockMovement.kind,
      quantity: stockMovement.quantityDelta,
      lotId: lot.id,
      productId: lot.productId,
      number: lot.lotNumber,
      expiryOn: lot.expiryOn,
    })
    .from(stockMovement)
    .innerJoin(lot, eq(lot.id, stockMovement.lotId))
    .where(inArray(stockMovement.invoiceLineId, [...lineIds]))
    .orderBy(asc(lot.expiryOn), asc(lot.id))
  return rows.flatMap(({ lineId, ...row }) => (lineId === null ? [] : [{ lineId, ...row }]))
}

/**
 * What can be sold of the lots, in the order it is taken, in thousandths: first what the corrected invoice's lines took
 * of each, `kept`, whatever its expiry, since the client had it and it was never back on the shelf, but no more than
 * that; then what can be used of the shelf, in the order of the lots.
 */
function shelfOf(lots: Awaited<ReturnType<typeof lotsOf>>, kept: Awaited<ReturnType<typeof movedBy>>) {
  const keptOf = (id: string, onHand: number) => {
    const took = kept.filter((item) => item.kind === 'sale' && item.lotId === id)
    return Math.min(
      onHand,
      took.reduce((sum, { quantity }) => sum + thousandths(-quantity), 0),
    )
  }
  const counted = lots.map(({ id, productId, usable, onHand }) => {
    const all = thousandths(onHand)
    const had = keptOf(id, all)
    return { id, productId, had, rest: usable ? all - had : 0 }
  })
  return [
    ...counted.map(({ id, productId, had }) => ({ id, productId, left: had })),
    ...counted.map(({ id, productId, rest }) => ({ id, productId, left: rest })),
  ]
}

/**
 * Every lot of the products at a location, the first to expire first; with `lock`, locked until the request ends and
 * read as they are then, in the one order everything that takes several lots locks them in (product, batch, lot id).
 */
async function lotsOf(locationId: string, productIds: readonly string[], lock?: 'lock') {
  const { db } = practiceContext()
  const query = db
    .select({
      id: lot.id,
      productId: lot.productId,
      expiryOn: lot.expiryOn,
      receivedAt: lot.receivedAt,
      onHand: lot.quantityOnHand,
      usable: sql<boolean>`${isUsable()}`,
    })
    .from(lot)
    .innerJoin(stockLocation, eq(stockLocation.id, lot.stockLocationId))
    .where(and(inArray(lot.productId, [...productIds]), eq(stockLocation.locationId, locationId)))
    .orderBy(asc(lot.productId), asc(lot.lotNumber), asc(lot.id))
  const rows = await (lock ? query.for('no key update', { of: lot }) : query)
  return rows.toSorted(
    (a, b) => a.expiryOn.localeCompare(b.expiryOn) || a.receivedAt.getTime() - b.receivedAt.getTime(),
  )
}
