import { and, asc, eq, exists, gt, isNotNull, ne, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { staffMember } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { lot, product, stockCount, stockCountLine, stockLocation, stockMovement } from './schema.js'

/**
 * Counting a place of the request's location while the clinic goes on working (spec #68, "Counts"; #72; ADR 0013). What
 * a batch held is read as its number is saved (read_expected()), so what leaves it after is not taken for a loss; the
 * close writes the differences, and only then does any balance move.
 */

/** Start counting a place. */
export async function openCount({ id, placeId }: { id: string; placeId: string }) {
  const { db, location: at, actor } = practiceContext()
  const [place] = await db
    .select({ id: stockLocation.id })
    .from(stockLocation)
    .where(and(eq(stockLocation.id, placeId), eq(stockLocation.locationId, at.id), eq(stockLocation.active, true)))
  if (!place) return { status: 'no-place' as const }
  const opened = await db
    .insert(stockCount)
    .values({ id, locationId: at.id, stockLocationId: placeId, openedBy: actor.id })
    .onConflictDoNothing()
    .returning({ id: stockCount.id })
  if (opened.length > 0) return { status: 'saved' as const }
  // Either this id was sent before, or the place has a count open already.
  const [before] = await db
    .select({ placeId: stockCount.stockLocationId })
    .from(stockCount)
    .where(eq(stockCount.id, id))
  if (!before) return { status: 'already-open' as const }
  return { status: before.placeId === placeId ? ('saved' as const) : ('taken' as const) }
}

/**
 * A count of the request's location: while it is open, every batch in its place with something in it or a number saved;
 * once closed, what was counted. Undefined when there is no such count.
 */
export async function countById(id: string) {
  const { db, location: at } = practiceContext()
  const closer = alias(staffMember, 'closer')
  const [count] = await db
    .select({
      id: stockCount.id,
      place: { id: stockLocation.id, name: stockLocation.name },
      openedBy: { id: staffMember.id, displayName: staffMember.displayName },
      openedAt: stockCount.openedAt,
      closedBy: { id: closer.id, displayName: closer.displayName },
      closedAt: stockCount.closedAt,
      reason: stockCount.reason,
    })
    .from(stockCount)
    .innerJoin(stockLocation, eq(stockLocation.id, stockCount.stockLocationId))
    .innerJoin(staffMember, eq(staffMember.id, stockCount.openedBy))
    .leftJoin(closer, eq(closer.id, stockCount.closedBy))
    .where(and(eq(stockCount.id, id), eq(stockCount.locationId, at.id)))
  if (!count) return undefined
  const { closedBy, closedAt, reason, ...opened } = count
  const isCounted = isNotNull(stockCountLine.counted)
  const rows = await db
    .select({
      lotId: lot.id,
      product: {
        id: product.id,
        nameAz: product.nameAz,
        nameRu: product.nameRu,
        nameEn: product.nameEn,
        strength: product.strength,
        unit: product.stockUnit,
      },
      batch: { number: lot.lotNumber, expiryOn: lot.expiryOn },
      quarantined: sql<boolean>`${lot.status} = 'quarantined'`,
      onHand: lot.quantityOnHand,
      expected: stockCountLine.expected,
      counted: stockCountLine.counted,
    })
    .from(lot)
    .innerJoin(product, eq(product.id, lot.productId))
    .leftJoin(stockCountLine, and(eq(stockCountLine.lotId, lot.id), eq(stockCountLine.stockCountId, id)))
    .where(
      and(eq(lot.stockLocationId, count.place.id), closedAt ? isCounted : or(gt(lot.quantityOnHand, 0), isCounted)),
    )
    .orderBy(asc(lot.productId), asc(lot.expiryOn), asc(lot.lotNumber))
  return {
    ...opened,
    closed: closedBy && closedAt && { by: closedBy, at: closedAt, reason },
    lines: rows.map(({ product: { nameAz, nameRu, nameEn, ...row }, ...line }) => ({
      ...line,
      product: { ...row, names: { az: nameAz, ru: nameRu, en: nameEn } },
    })),
  }
}

/**
 * Save what was counted of a batch, beside what it holds now, or take it back (null). A number typed again is counted
 * again, the same one too (ADR 0013).
 */
export async function saveCounted({
  countId,
  lotId,
  counted,
}: {
  countId: string
  lotId: string
  counted: number | null
}) {
  const { db } = practiceContext()
  // Shared, as lock_parent() locks it: people count side by side, and a close waits for the numbers under way.
  const count = await lockCount(countId, 'share')
  if (!count) return { status: 'no-count' as const }
  if (count.status === 'closed') return { status: 'closed' as const }
  const [inPlace] = await db
    .select({ id: lot.id })
    .from(lot)
    .where(and(eq(lot.id, lotId), eq(lot.stockLocationId, count.placeId)))
  if (!inPlace) return { status: 'no-batch' as const }
  await db
    .insert(stockCountLine)
    .values({ stockCountId: countId, lotId, counted })
    .onConflictDoUpdate({
      target: [stockCountLine.stockCountId, stockCountLine.lotId],
      set: { counted },
    })
  return { status: 'saved' as const }
}

/**
 * Close a count: a movement of the difference, with the reason, for each batch that differs (ADR 0013), all or none (IN-3).
 * Batches that by now hold less than their difference takes are named, to be counted again.
 */
export async function closeCount({ id, reason }: { id: string; reason: string | null }) {
  const { db, location: at, actor } = practiceContext()
  const count = await lockCount(id, 'update')
  if (!count) return { status: 'no-count' as const }
  // By who closes it now, it is their own request sent again; a colleague's says another reason and other numbers.
  if (count.status === 'closed')
    return { status: count.closedBy === actor.id ? ('saved' as const) : ('closed' as const) }
  const lineOfLot = and(eq(stockCountLine.lotId, lot.id), eq(stockCountLine.stockCountId, id))
  const inCount = db.select({ one: sql`1` }).from(stockCountLine).where(lineOfLot)
  // Every lot is locked before the first movement, in the order a delivery takes them (docs/database.md).
  const inOrder = [asc(lot.productId), asc(lot.lotNumber), asc(lot.id)] as const
  await db
    .select({ id: lot.id })
    .from(lot)
    .where(exists(inCount))
    .orderBy(...inOrder)
    .for('no key update')
  // Subtracted by the database, whose numbers are exact.
  const difference = sql<string>`${stockCountLine.counted} - ${stockCountLine.expected}`
  const differing = await db
    .select({
      lineId: stockCountLine.id,
      lotId: lot.id,
      difference,
      isShort: sql<boolean>`${lot.quantityOnHand} + ${difference} < 0`,
    })
    .from(stockCountLine)
    .innerJoin(lot, lineOfLot)
    .where(ne(stockCountLine.counted, stockCountLine.expected))
    .orderBy(...inOrder)
  if (differing.length > 0 && reason === null) return { status: 'reason-required' as const }
  const short = differing.filter(({ isShort }) => isShort)
  if (short.length > 0) return { status: 'count-again' as const, lotIds: short.map(({ lotId }) => lotId) }
  if (differing.length > 0) {
    await db.insert(stockMovement).values(
      differing.map((line) => ({
        locationId: at.id,
        lotId: line.lotId,
        quantityDelta: sql`${line.difference}::numeric`,
        kind: 'count' as const,
        stockCountLineId: line.lineId,
        reason,
      })),
    )
  }
  await db
    .update(stockCount)
    .set({ status: 'closed', closedBy: actor.id, closedAt: sql`now()`, reason: differing.length > 0 ? reason : null })
    .where(eq(stockCount.id, id))
  return { status: 'saved' as const }
}

/** The state of a count of the request's location, locked until the request ends. */
async function lockCount(id: string, strength: 'share' | 'update') {
  const { db, location: at } = practiceContext()
  const [found] = await db
    .select({ status: stockCount.status, placeId: stockCount.stockLocationId, closedBy: stockCount.closedBy })
    .from(stockCount)
    .where(and(eq(stockCount.id, id), eq(stockCount.locationId, at.id)))
    .for(strength)
  return found
}
