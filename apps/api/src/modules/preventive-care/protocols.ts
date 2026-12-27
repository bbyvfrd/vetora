import { and, asc, eq, sql } from 'drizzle-orm'
import { PREVENTIVE_KINDS, sqlList } from '../../platform/db/domains.js'
import { practiceContext } from '../../platform/request-context.js'
import { preventiveProtocol, preventiveRecord } from './schema.js'

/** The practice's protocols (PT-3; spec #90; ADR 0017): how long until the next one, for each species. */

type ProtocolRow = typeof preventiveProtocol.$inferSelect

/** A protocol as whatever was given under it names it. */
export const protocolName = (row: Pick<ProtocolRow, 'id' | 'kind' | 'nameAz' | 'nameRu' | 'nameEn'>) => ({
  id: row.id,
  kind: row.kind,
  name: { az: row.nameAz, ru: row.nameRu, en: row.nameEn },
})

/** Vaccines first, then worms, then parasites, each in the order they were added. */
export const inOrder = [
  sql`array_position(array[${sqlList(PREVENTIVE_KINDS)}], ${preventiveProtocol.kind})`,
  asc(preventiveProtocol.createdAt),
  asc(preventiveProtocol.id),
]

const intervalOf = ({ intervalDays, youngUntilWeeks, youngIntervalDays }: ProtocolRow) => ({
  days: intervalDays,
  young:
    youngUntilWeeks === null || youngIntervalDays === null
      ? null
      : { untilWeeks: youngUntilWeeks, days: youngIntervalDays },
})

/** Whether something can be given under the protocol to an animal of the species: it is theirs, and still used. */
export async function isOffered(protocolId: string, speciesId: string): Promise<boolean> {
  const { db } = practiceContext()
  const [row] = await db
    .select({ id: preventiveProtocol.id })
    .from(preventiveProtocol)
    .where(
      and(
        eq(preventiveProtocol.id, protocolId),
        eq(preventiveProtocol.speciesId, speciesId),
        eq(preventiveProtocol.active, true),
      ),
    )
  return row !== undefined
}

/** The protocols offered for a species, each with the products last given under it. */
export async function protocolsFor(speciesId: string) {
  const { db } = practiceContext()
  const rows = await db
    .select()
    .from(preventiveProtocol)
    .where(and(eq(preventiveProtocol.speciesId, speciesId), eq(preventiveProtocol.active, true)))
    .orderBy(...inOrder)
  const lastUses = await db
    .selectDistinctOn([preventiveRecord.productId], {
      productId: preventiveRecord.productId,
      protocolId: preventiveRecord.protocolId,
    })
    .from(preventiveRecord)
    .innerJoin(preventiveProtocol, eq(preventiveProtocol.id, preventiveRecord.protocolId))
    .where(
      and(
        eq(preventiveProtocol.speciesId, speciesId),
        sql`${preventiveRecord.productId} is not null`,
        sql`${preventiveRecord.removedAt} is null`,
      ),
    )
    .orderBy(preventiveRecord.productId, sql`${preventiveRecord.createdAt} desc`, sql`${preventiveRecord.id} desc`)
  return rows.map((row) => ({
    ...protocolName(row),
    interval: intervalOf(row),
    productIds: lastUses.flatMap(({ productId, protocolId }) =>
      productId && protocolId === row.id ? [productId] : [],
    ),
  }))
}
