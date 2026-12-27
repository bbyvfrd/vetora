import { and, asc, desc, eq, inArray, isNull, max, ne, or } from 'drizzle-orm'
import { staffMember } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { amendmentsOf, type Section } from './amendments.js'
import { diagnosesOf } from './diagnoses.js'
import { clinicalObservation, encounter } from './schema.js'

/**
 * A patient's visits and weights over time (spec #83, stories 2 and 5; #84), whichever client they were for and at
 * whichever location: the record follows the animal (PT-1). A cancelled visit reads as gone, and its weights with it.
 */

/**
 * The patient's visits, the newest first, each with its reason and its diagnosis as they read now, as last amended
 * (CR-1). The diagnoses listed stand for the note's text, and an amendment of that text is read after them, as on the
 * visit's own page.
 */
export async function visitsOf(patientId: string) {
  const { db } = practiceContext()
  const rows = await db
    .select({
      id: encounter.id,
      status: encounter.status,
      startedAt: encounter.startedAt,
      veterinarianId: encounter.veterinarianId,
      veterinarianName: staffMember.displayName,
      reasonForVisit: encounter.reasonForVisit,
      diagnosis: encounter.diagnosisText,
    })
    .from(encounter)
    .innerJoin(staffMember, eq(staffMember.id, encounter.veterinarianId))
    .where(and(eq(encounter.patientId, patientId), ne(encounter.status, 'discarded')))
    .orderBy(desc(encounter.startedAt), desc(encounter.id))
  const ids = rows.map(({ id }) => id)
  const [amendments, diagnoses] = await Promise.all([amendmentsOf(ids), diagnosesOf(ids)])
  const amended = (id: string, section: Section) =>
    amendments.get(id)?.findLast((amendment) => amendment.section === section)?.newText
  const listed = (id: string) =>
    diagnoses
      .get(id)
      ?.map(({ text }) => text)
      .join(', ')
  const concluded = (id: string, noted: string | null) => {
    const list = listed(id)
    return list
      ? [list, amended(id, 'diagnosis')].filter(Boolean).join('; ')
      : (amended(id, 'diagnosis') ?? noted ?? '')
  }
  return rows.map(({ status, veterinarianId, veterinarianName, reasonForVisit, diagnosis, ...visit }) => ({
    ...visit,
    // The cancelled ones were filtered out above.
    status: status as 'draft' | 'finalised',
    veterinarian: { id: veterinarianId, displayName: veterinarianName },
    reasonForVisit: amended(visit.id, 'reasonForVisit') ?? reasonForVisit ?? '',
    diagnosis: concluded(visit.id, diagnosis),
  }))
}

/** Every weight of the patient, the oldest first (PT-2). */
export async function weightsOf(patientId: string) {
  const { db } = practiceContext()
  return db
    .select({
      id: clinicalObservation.id,
      kg: clinicalObservation.value,
      occurredAt: clinicalObservation.occurredAt,
    })
    .from(clinicalObservation)
    .leftJoin(encounter, eq(encounter.id, clinicalObservation.encounterId))
    .where(
      and(
        eq(clinicalObservation.patientId, patientId),
        eq(clinicalObservation.kind, 'weight'),
        or(isNull(clinicalObservation.encounterId), ne(encounter.status, 'discarded')),
      ),
    )
    .orderBy(asc(clinicalObservation.occurredAt), asc(clinicalObservation.id))
}

/** When each patient's last visit started, by the patient's id; none for one never seen. */
export async function lastSeen(patientIds: readonly string[]): Promise<Map<string, Date>> {
  if (patientIds.length === 0) return new Map()
  const { db } = practiceContext()
  const rows = await db
    .select({ patientId: encounter.patientId, at: max(encounter.startedAt) })
    .from(encounter)
    .where(and(inArray(encounter.patientId, [...patientIds]), ne(encounter.status, 'discarded')))
    .groupBy(encounter.patientId)
  return new Map(rows.flatMap(({ patientId, at }) => (at ? [[patientId, at] as const] : [])))
}

/** The patients seen last, the latest first. */
export async function patientsSeenLast(limit: number): Promise<string[]> {
  const { db } = practiceContext()
  const rows = await db
    .select({ patientId: encounter.patientId })
    .from(encounter)
    .where(ne(encounter.status, 'discarded'))
    .groupBy(encounter.patientId)
    .orderBy(desc(max(encounter.startedAt)))
    .limit(limit)
  return rows.map(({ patientId }) => patientId)
}
