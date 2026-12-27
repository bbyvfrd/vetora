import { and, asc, eq, ne, sql } from 'drizzle-orm'
import type { LangCode, StockLocationKind } from '../../platform/db/domains.js'
import { STORE_NAMES } from '../../platform/db/new-location.js'
import { location } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { asRead } from '../../platform/rows.js'
import { stockCount, stockLocation } from './schema.js'

/** The places stock is kept in (spec #68, "Places"; #70, #71): read for every branch, kept for the request's own (IN-5). */

/** A stock location in use, of a branch in use. */
export const inUse = () => and(eq(stockLocation.active, true), eq(location.active, true))

/** The places stock is kept in, of every branch in use, by branch and name, each with the count of it that is open. */
export async function stockPlaces() {
  const { db, location: at } = practiceContext()
  return db
    .select({
      id: stockLocation.id,
      name: stockLocation.name,
      kind: stockLocation.kind,
      location: { id: location.id, name: location.name },
      here: sql<boolean>`${location.id} = ${at.id}`,
      openCountId: stockCount.id,
    })
    .from(stockLocation)
    .innerJoin(location, eq(location.id, stockLocation.locationId))
    .leftJoin(stockCount, and(eq(stockCount.stockLocationId, stockLocation.id), eq(stockCount.status, 'open')))
    .where(inUse())
    .orderBy(asc(location.name), asc(stockLocation.name), asc(stockLocation.id))
}

/** Add a place to the request's location, or give one of its places another name and kind. */
export async function savePlace(place: { id: string; name: string; kind: StockLocationKind }) {
  const { db, location: at } = practiceContext()
  const { id, name, kind } = place
  const others = await db
    .select({ name: stockLocation.name })
    .from(stockLocation)
    .where(and(eq(stockLocation.locationId, at.id), eq(stockLocation.active, true), ne(stockLocation.id, id)))
  if (others.some((other) => asRead(other.name) === asRead(name))) return { status: 'name-taken' as const }
  const saved = await db
    .insert(stockLocation)
    .values({ id, name, kind, locationId: at.id })
    .onConflictDoUpdate({
      target: stockLocation.id,
      set: { name, kind },
      setWhere: and(eq(stockLocation.locationId, at.id), eq(stockLocation.active, true)),
    })
    .returning({ id: stockLocation.id })
  // The id of a place of another branch, or of one no longer in use, is left as it is.
  return { status: saved.length > 0 ? ('saved' as const) : ('taken' as const) }
}

/** The Store a new location starts with, named in the practice's language. */
export async function addStore(locationId: string, language: LangCode): Promise<void> {
  await practiceContext().db.insert(stockLocation).values({ locationId, name: STORE_NAMES[language], kind: 'store' })
}
