import { and, eq, inArray, isNull } from 'drizzle-orm'
import { staffMember } from '../../platform/db/platform-tables.js'
import { readPracticeToday } from '../../platform/practice-day.js'
import { practiceContext } from '../../platform/request-context.js'
import { followLatest, latestFirst } from './due.js'
import { isOffered, protocolName } from './protocols.js'
import { preventiveProtocol, preventiveRecord } from './schema.js'

/**
 * What an animal was given under a protocol (spec #90; ADR 0017). The caller holds the animal, so two records at once
 * leave it one open due item, and the dose, its stock, its charge, the record and what is due are one transaction.
 */

/** What was given at a visit, and to whom. */
export type Giving = {
  administrationId: string
  encounterId: string
  productId: string
  patient: { id: string; speciesId: string }
}
export type Scheduled = { protocolId: string; nextDueOn: string | null }

export type RecordRefusal =
  /** The protocol is of another species, or no longer used, or not there. */
  | 'no-protocol'
  /** The next one is due on the day this one was given, or before. */
  | 'next-too-soon'

/** Record what was just given, today where the practice is. */
export async function recordGiving(giving: Giving, scheduled: Scheduled): Promise<'recorded' | RecordRefusal> {
  const { db, actor } = practiceContext()
  const { patient, ...given } = giving
  const { protocolId, nextDueOn } = scheduled
  if (!(await isOffered(protocolId, patient.speciesId))) return 'no-protocol'
  const givenOn = await readPracticeToday()
  if (nextDueOn && nextDueOn <= givenOn) return 'next-too-soon'
  await db
    .insert(preventiveRecord)
    .values({ patientId: patient.id, protocolId, ...given, givenOn, nextDueOn, recordedBy: actor.id })
  await followLatest(patient.id, protocolId)
  return 'recorded'
}

/** What each thing given was recorded under, and when the next one is due, by its id. */
export async function schedulesOf(administrationIds: readonly string[]) {
  if (administrationIds.length === 0) return new Map<string, never>()
  const { db } = practiceContext()
  const rows = await db
    .select({
      id: preventiveRecord.administrationId,
      protocol: preventiveProtocol,
      nextDueOn: preventiveRecord.nextDueOn,
    })
    .from(preventiveRecord)
    .innerJoin(preventiveProtocol, eq(preventiveProtocol.id, preventiveRecord.protocolId))
    .where(and(inArray(preventiveRecord.administrationId, [...administrationIds]), isNull(preventiveRecord.removedAt)))
  return new Map(
    rows.flatMap(({ id, protocol, nextDueOn }) =>
      id ? [[id, { protocol: protocolName(protocol), nextDueOn }] as const] : [],
    ),
  )
}

/** Everything an animal was given on a schedule and was not taken off, the last given first. */
export async function recordsOf(patientId: string) {
  const { db } = practiceContext()
  const rows = await db
    .select({
      row: preventiveRecord,
      protocol: preventiveProtocol,
      recordedBy: { id: staffMember.id, displayName: staffMember.displayName },
    })
    .from(preventiveRecord)
    .innerJoin(preventiveProtocol, eq(preventiveProtocol.id, preventiveRecord.protocolId))
    .innerJoin(staffMember, eq(staffMember.id, preventiveRecord.recordedBy))
    .where(and(eq(preventiveRecord.patientId, patientId), isNull(preventiveRecord.removedAt)))
    .orderBy(...latestFirst)
  return rows.map(({ row, protocol, recordedBy }) => ({
    id: row.id,
    protocol: protocolName(protocol),
    givenOn: row.givenOn,
    nextDueOn: row.nextDueOn,
    /** What was given at a visit; null for something given elsewhere, which its product and batch say. */
    given:
      row.encounterId && row.administrationId
        ? { visitId: row.encounterId, administrationId: row.administrationId }
        : null,
    elsewhere: { product: row.productName, batchNumber: row.batchNumber },
    recordedBy,
  }))
}
