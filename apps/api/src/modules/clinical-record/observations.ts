import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import { staffMember } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { waitingArrival } from '../scheduling/index.js'
import { clinicalObservation, encounter, type OBSERVATION_KINDS } from './schema.js'

/**
 * The vital signs of a visit (#23; spec #18, "Tables": `clinical_observation`): a reading recorded on a visit, or a
 * weight in the Queue before it (#81), as the actor, timed now at the request's location, the visit's readings, and the patient's last weight. Everything runs in
 * the request's transaction (practiceContext()). The database holds the rules whatever this code does: value, unit,
 * time and measurer required and each kind in its unit (CR-3), no change to a reading through the practice role
 * (PT-2), and no reading on a finalised visit (lock_parent(), CR-1, AC-2), which surfaces as the request's 409.
 */

export type ObservationKind = (typeof OBSERVATION_KINDS)[number]

/** A reading as the API answers it. */
export type ObservationRow = {
  id: string
  kind: ObservationKind
  value: number
  unit: string
  occurredAt: Date
  measuredBy: { id: string; displayName: string }
}

export type RecordOutcome =
  /** Written now; or already there for this visit (a retry), as it was written. */
  | { status: 'recorded' | 'existing'; observation: ObservationRow }
  /** No such visit, or a cancelled one; nobody waiting. */
  | { status: 'missing' }
  /** The id names a reading taken elsewhere. */
  | { status: 'taken' }

/** What a reading is read with: the reading, its visit, and its measurer's name. */
const columns = {
  id: clinicalObservation.id,
  encounterId: clinicalObservation.encounterId,
  arrivalId: clinicalObservation.arrivalId,
  kind: clinicalObservation.kind,
  value: clinicalObservation.value,
  unit: clinicalObservation.unit,
  occurredAt: clinicalObservation.occurredAt,
  measuredById: clinicalObservation.measuredBy,
  measuredByName: staffMember.displayName,
}

/** A reading as `columns` selects it. */
type ReadingRow = NonNullable<Awaited<ReturnType<typeof readingById>>>

const answered = ({
  measuredById,
  measuredByName,
  encounterId: _visit,
  arrivalId: _arrival,
  ...row
}: ReadingRow): ObservationRow => ({
  ...row,
  measuredBy: { id: measuredById, displayName: measuredByName },
})

/** One reading by its id, with its measurer's name and its visit; undefined when there is none. */
async function readingById(id: string) {
  const { db } = practiceContext()
  const [row] = await db
    .select(columns)
    .from(clinicalObservation)
    .innerJoin(staffMember, eq(staffMember.id, clinicalObservation.measuredBy))
    .where(eq(clinicalObservation.id, id))
  return row
}

/** A reading already stored under the id: the same answer for its own visit, a refusal for any other. */
const asRetry = (row: ReadingRow, from: ReadingOf): RecordOutcome =>
  row.encounterId === from.encounterId && row.arrivalId === from.arrivalId
    ? { status: 'existing', observation: answered(row) }
    : { status: 'taken' }

/** Where a reading is taken: on a visit, or in the Queue before it (ADR 0015). */
type ReadingOf = { encounterId: string; arrivalId: null } | { encounterId: null; arrivalId: string }

type NewReading = { id: string; kind: ObservationKind; value: number; unit: string }

/**
 * Record a reading on a visit (spec #18: "record a reading on a visit"), measured by the actor, now, at the request's
 * location, for the visit's patient. The same id again changes nothing and answers the reading as stored. A completed
 * visit is refused by the database (vetora.frozen_record); a cancelled one reads as gone.
 */
export async function recordObservation(input: NewReading & { encounterId: string }): Promise<RecordOutcome> {
  const { db } = practiceContext()
  const { encounterId, ...reading } = input
  const from = { encounterId, arrivalId: null }
  const stored = await readingById(reading.id)
  if (stored) return asRetry(stored, from)
  const [visit] = await db
    .select({ patientId: encounter.patientId, status: encounter.status })
    .from(encounter)
    .where(eq(encounter.id, encounterId))
  if (!visit || visit.status === 'discarded') return { status: 'missing' }
  return write(reading, visit.patientId, from)
}

/**
 * Record a weight of somebody in the Queue (spec #79, story 9): the visit that starts from their arrival reads it as its
 * own. Nobody waiting under the id reads as missing.
 */
export async function weighArrival(input: { id: string; arrivalId: string; kg: number }): Promise<RecordOutcome> {
  const { id, arrivalId, kg } = input
  const from = { encounterId: null, arrivalId }
  const stored = await readingById(id)
  if (stored) return asRetry(stored, from)
  const waiting = await waitingArrival(arrivalId)
  if (!waiting) return { status: 'missing' }
  return write({ id, kind: 'weight', value: kg, unit: 'kg' }, waiting.patientId, from)
}

/** Write a reading of the patient, measured by the actor, now, at the request's location. */
async function write(reading: NewReading, patientId: string, from: ReadingOf): Promise<RecordOutcome> {
  const { db, location, actor } = practiceContext()
  const created = await db
    .insert(clinicalObservation)
    .values({ ...reading, ...from, locationId: location.id, patientId, measuredBy: actor.id })
    .onConflictDoNothing({ target: clinicalObservation.id })
    .returning({ id: clinicalObservation.id })
  const row = await readingById(reading.id)
  // The key holds the row: written above, or by a request with the same id that came first.
  if (!row) throw new Error('a recorded reading is not there')
  return created.length > 0 ? { status: 'recorded', observation: answered(row) } : asRetry(row, from)
}

/** The newest weight taken of each arrival since it came, in kg, by the arrival's id. */
export async function weightsOfArrivals(ids: readonly string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map()
  const { db } = practiceContext()
  const rows = await db
    .select({ arrivalId: clinicalObservation.arrivalId, kg: clinicalObservation.value })
    .from(clinicalObservation)
    .where(and(inArray(clinicalObservation.arrivalId, [...ids]), eq(clinicalObservation.kind, 'weight')))
    .orderBy(asc(clinicalObservation.occurredAt), asc(clinicalObservation.id))
  // The later ones overwrite the earlier.
  return new Map(rows.flatMap(({ arrivalId, kg }) => (arrivalId ? [[arrivalId, kg] as const] : [])))
}

/** A visit's readings: its own, and those of the arrival it started from (ADR 0015). */
const isOfVisit = (visitId: string) =>
  or(
    eq(clinicalObservation.encounterId, visitId),
    eq(
      clinicalObservation.arrivalId,
      sql`(select ${encounter.arrivalId} from ${encounter} where ${encounter.id} = ${visitId})`,
    ),
  )

/** The readings of a visit that is not cancelled, oldest first; undefined when there is no such visit. */
export async function visitObservations(encounterId: string): Promise<ObservationRow[] | undefined> {
  const { db } = practiceContext()
  const [visit] = await db
    .select({ status: encounter.status })
    .from(encounter)
    .where(and(eq(encounter.id, encounterId), ne(encounter.status, 'discarded')))
  if (!visit) return undefined
  const rows = await db
    .select(columns)
    .from(clinicalObservation)
    .innerJoin(staffMember, eq(staffMember.id, clinicalObservation.measuredBy))
    .where(isOfVisit(encounterId))
    .orderBy(asc(clinicalObservation.occurredAt), asc(clinicalObservation.id))
  return rows.map(answered)
}

/**
 * The patient's last weight (spec #18: "the visit page reads the patient's last weight observation"): the newest
 * weight reading across their visits, or one taken in the Queue; a cancelled visit's own readings read as gone with it,
 * and so do `excludingVisit`'s, the visit page's own (story 41: the weight from before this visit, so a change shows).
 * Null when there is none.
 */
export async function lastWeight(patientId: string, excludingVisit?: string): Promise<ObservationRow | null> {
  const { db } = practiceContext()
  const [row] = await db
    .select(columns)
    .from(clinicalObservation)
    .innerJoin(staffMember, eq(staffMember.id, clinicalObservation.measuredBy))
    .leftJoin(encounter, eq(encounter.id, clinicalObservation.encounterId))
    .where(
      and(
        eq(clinicalObservation.patientId, patientId),
        eq(clinicalObservation.kind, 'weight'),
        or(isNull(clinicalObservation.encounterId), ne(encounter.status, 'discarded')),
        excludingVisit ? sql`(${isOfVisit(excludingVisit)}) is not true` : undefined,
      ),
    )
    .orderBy(desc(clinicalObservation.occurredAt), desc(clinicalObservation.id))
    .limit(1)
  return row ? answered(row) : null
}

/** The weight a dose is worked out from (#44): the reading, and whether this visit took it. */
export type DoseWeight = { observationId: string; kg: number; occurredAt: Date; onThisVisit: boolean }

/**
 * The weight a visit's doses rest on (spec #41, "The dose calculator"; stories 14 and 15): the newest one taken on the
 * visit, else the patient's newest, a cancelled visit's left out as lastWeight() does. Null when there is none.
 */
export async function doseWeight(visit: { id: string; patientId: string }): Promise<DoseWeight | null> {
  const { db } = practiceContext()
  const [taken] = await db
    .select(columns)
    .from(clinicalObservation)
    .innerJoin(staffMember, eq(staffMember.id, clinicalObservation.measuredBy))
    .where(and(isOfVisit(visit.id), eq(clinicalObservation.kind, 'weight')))
    .orderBy(desc(clinicalObservation.occurredAt), desc(clinicalObservation.id))
    .limit(1)
  const row = taken ?? (await lastWeight(visit.patientId, visit.id))
  return row && { observationId: row.id, kg: row.value, occurredAt: row.occurredAt, onThisVisit: taken !== undefined }
}
