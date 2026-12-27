import { and, desc, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import { practiceSettings, staffMember } from '../../platform/db/platform-tables.js'
import { readPracticeToday } from '../../platform/practice-day.js'
import { practiceContext } from '../../platform/request-context.js'
import { discardVisitInvoice } from '../billing/index.js'
import { cancelDraftPrescription } from '../prescription-dispensing/index.js'
import { type Turn, turnDone, turnUndone } from '../scheduling/index.js'
import { careRelationship, encounter } from './schema.js'

/**
 * The Clinical Record module's work for a request (spec #18, "Visit and money behaviour"; #22): a visit started, its
 * draft note saved against its version, completed with the care relationship it needs, or cancelled while a draft,
 * and the day's visits at a location. Everything runs in the request's transaction (practiceContext()), as the actor.
 * The database holds the rules whatever this code does: the finalise trigger (CR-2, CR-4, the reason and its reporter)
 * and the freeze (CR-1); a refusal there surfaces as the request's 409 naming the rule.
 */

/** The six sections of a note as the API carries them, blank as an empty string. */
export type NoteText = {
  reasonForVisit: string
  anamnesis: string
  examination: string
  diagnosis: string
  treatment: string
  recommendations: string
}

/** How a change against a version ended: the new version, a stale version, or no such visit (or a cancelled one). */
export type ChangeOutcome = { status: 'changed'; version: number } | { status: 'stale' } | { status: 'missing' }

export type StartOutcome =
  /** Written now; or already there for this patient (a retry). */
  | 'started'
  | 'existing'
  /** The id names a visit of another patient. */
  | 'taken'

/**
 * Start a draft visit (spec #18: Start visit) as the actor, its veterinarian, at the request's location, now, from
 * where `turn` says it came (ADR 0015): the arrival or the house call it names, whose client is the visit's and the
 * reporter of what the note will say they told (CR-5), starting with why they came. The same id again changes nothing.
 */
export async function startEncounter({ id, turn }: { id: string; turn: Turn }): Promise<StartOutcome> {
  const { db, location, actor } = practiceContext()
  const created = await db
    .insert(encounter)
    .values({
      id,
      locationId: location.id,
      patientId: turn.patientId,
      clientId: turn.clientId,
      arrivalId: turn.arrivalId,
      appointmentId: turn.appointmentId,
      reasonForVisit: turn.reason,
      reportedByClientId: turn.clientId,
      veterinarianId: actor.id,
    })
    .onConflictDoNothing()
    .returning({ id: encounter.id })
  if (created.length > 0) return 'started'
  return (await startedVisit(id))?.patientId === turn.patientId ? 'existing' : 'taken'
}

/** Whose visit an id is, and what it came from, whatever became of it; undefined when nothing was started under it. */
export async function startedVisit(id: string) {
  const { db } = practiceContext()
  const [row] = await db
    .select({
      patientId: encounter.patientId,
      clientId: encounter.clientId,
      arrivalId: encounter.arrivalId,
      appointmentId: encounter.appointmentId,
    })
    .from(encounter)
    .where(eq(encounter.id, id))
  return row
}

/** The newest visit an appointment led to that is not cancelled; null when there is none. */
export async function visitOfAppointment(appointmentId: string): Promise<string | null> {
  const { db } = practiceContext()
  const [row] = await db
    .select({ id: encounter.id })
    .from(encounter)
    .where(and(eq(encounter.appointmentId, appointmentId), ne(encounter.status, 'discarded')))
    .orderBy(desc(encounter.startedAt), desc(encounter.id))
    .limit(1)
  return row?.id ?? null
}

/** Blank text is no text: the columns hold null, as the reporter check and the finalise trigger read them. */
const textOrNull = (value: string) => (value.trim() === '' ? null : value)

/** A visit that is not cancelled, with its veterinarian's name and its note; undefined when there is none. */
export async function readEncounter(id: string) {
  const { db } = practiceContext()
  const [row] = await db
    .select({ visit: encounter, veterinarianName: staffMember.displayName })
    .from(encounter)
    .innerJoin(staffMember, eq(staffMember.id, encounter.veterinarianId))
    .where(and(eq(encounter.id, id), ne(encounter.status, 'discarded')))
  if (!row) return undefined
  const { visit, veterinarianName } = row
  return {
    id: visit.id,
    // A cancelled visit was filtered out above.
    status: visit.status as 'draft' | 'finalised',
    version: visit.version,
    startedAt: visit.startedAt,
    finalisedAt: visit.finalisedAt,
    locationId: visit.locationId,
    patientId: visit.patientId,
    clientId: visit.clientId,
    veterinarian: { id: visit.veterinarianId, displayName: veterinarianName },
    note: {
      reasonForVisit: visit.reasonForVisit ?? '',
      anamnesis: visit.anamnesis ?? '',
      examination: visit.examination ?? '',
      diagnosis: visit.diagnosisText ?? '',
      treatment: visit.treatment ?? '',
      recommendations: visit.recommendations ?? '',
    },
  }
}

/**
 * A visit held as it stands until the request ends, for something about to be written beside its note (#46): Cancel visit
 * waits. Undefined when there is none, or it is cancelled.
 */
export async function holdVisit(id: string) {
  const { db } = practiceContext()
  const [row] = await db
    .select({ id: encounter.id, patientId: encounter.patientId, clientId: encounter.clientId })
    .from(encounter)
    .where(and(eq(encounter.id, id), ne(encounter.status, 'discarded')))
    .for('share')
  return row
}

/** Whose visit it is, without holding it; undefined for none, or a cancelled one, which reads as gone. */
export async function standingVisit(id: string) {
  const { db } = practiceContext()
  const [row] = await db
    .select({ id: encounter.id, patientId: encounter.patientId, clientId: encounter.clientId })
    .from(encounter)
    .where(and(eq(encounter.id, id), ne(encounter.status, 'discarded')))
  return row
}

/** Why a change against a version touched no row: a stale version, or no such visit (or a cancelled one). */
async function unchangedOutcome(id: string): Promise<ChangeOutcome> {
  const { db } = practiceContext()
  const [row] = await db.select({ status: encounter.status }).from(encounter).where(eq(encounter.id, id))
  if (!row || row.status === 'discarded') return { status: 'missing' }
  // The update matched no row although the visit stands: its version moved on.
  return { status: 'stale' }
}

/**
 * Save the six sections of a draft note (spec #18: the draft note's versioned save) against the version the person
 * read; the update bumps it. A completed visit is refused by the freeze (vetora.frozen_record).
 */
export async function saveNote(id: string, version: number, note: NoteText): Promise<ChangeOutcome> {
  const { db } = practiceContext()
  const [saved] = await db
    .update(encounter)
    .set({
      reasonForVisit: textOrNull(note.reasonForVisit),
      anamnesis: textOrNull(note.anamnesis),
      examination: textOrNull(note.examination),
      diagnosisText: textOrNull(note.diagnosis),
      treatment: textOrNull(note.treatment),
      recommendations: textOrNull(note.recommendations),
    })
    .where(and(eq(encounter.id, id), eq(encounter.version, version), ne(encounter.status, 'discarded')))
    .returning({ version: encounter.version })
  return saved ? { status: 'changed', version: saved.version } : unchangedOutcome(id)
}

/**
 * The care relationship a completion renews (CR-4, AC-14; spec 0002, "Value sourcing": Finalise an encounter), lapsing
 * the practice's lapse months from now: the patient's current one with the actor or, while delegation is on, with any
 * veterinarian of the practice, the actor's own first, locked and extended; else the actor's open one, lapsed, extended,
 * or a new one, in one statement on the one open row per patient and vet, so two completions at once cannot both
 * create one. Its id.
 */
async function renewCareRelationship(patientId: string, encounterId: string): Promise<string> {
  const { db, actor } = practiceContext()
  const lapses = sql`now() + make_interval(months => (select ${practiceSettings.careRelationshipLapseMonths} from ${practiceSettings}))`
  const [current] = await db
    .select({ id: careRelationship.id })
    .from(careRelationship)
    .innerJoin(staffMember, eq(staffMember.id, careRelationship.veterinarianId))
    .where(
      and(
        eq(careRelationship.patientId, patientId),
        isNull(careRelationship.endedAt),
        gt(careRelationship.lapsesAt, sql`now()`),
        // As the finalise trigger reads delegation: a colleague's counts while they hold the veterinarian role.
        or(
          eq(careRelationship.veterinarianId, actor.id),
          and(
            sql`(select ${practiceSettings.delegationEnabled} from ${practiceSettings})`,
            sql`'veterinarian' = any(${staffMember.roles})`,
          ),
        ),
      ),
    )
    .orderBy(sql`${careRelationship.veterinarianId} = ${actor.id} desc`, desc(careRelationship.lapsesAt))
    .limit(1)
    .for('update', { of: careRelationship })
  if (current) {
    // lapses_at only moves later (the set once class); a shorter lapse setting leaves it where it was.
    await db
      .update(careRelationship)
      .set({ lapsesAt: sql`greatest(${careRelationship.lapsesAt}, ${lapses})` })
      .where(eq(careRelationship.id, current.id))
    return current.id
  }
  const [row] = await db
    .insert(careRelationship)
    .values({
      patientId,
      veterinarianId: actor.id,
      establishedAt: sql`now()`,
      establishedByEncounterId: encounterId,
      lapsesAt: lapses,
    })
    .onConflictDoUpdate({
      target: [careRelationship.patientId, careRelationship.veterinarianId],
      targetWhere: sql`${careRelationship.endedAt} is null`,
      // lapses_at only moves later (the set once class); a shorter lapse setting leaves it where it was.
      set: { lapsesAt: sql`greatest(${careRelationship.lapsesAt}, excluded.lapses_at)` },
    })
    .returning({ id: careRelationship.id })
  if (!row) throw new Error('care relationship upsert returned no row')
  return row.id
}

/**
 * Complete a visit (spec #18: Complete visit) against the version the person read: the visit locked, the care
 * relationship renewed, then `finalised_at`, `finalised_by` and `ended_at` set at once, which the finalise trigger
 * checks and the freeze then holds; and its arrival and its appointment done (#81). A blank reason, or a visit already
 * final, is the database's refusal, and the request's rollback takes the relationship with it.
 */
export async function completeEncounter(id: string, version: number): Promise<ChangeOutcome> {
  const { db, actor } = practiceContext()
  const [visit] = await db
    .select({
      status: encounter.status,
      version: encounter.version,
      patientId: encounter.patientId,
      arrivalId: encounter.arrivalId,
      appointmentId: encounter.appointmentId,
    })
    .from(encounter)
    .where(eq(encounter.id, id))
    .for('update')
  if (!visit || visit.status === 'discarded') return { status: 'missing' }
  if (visit.version !== version) return { status: 'stale' }
  const careRelationshipId = visit.status === 'draft' ? await renewCareRelationship(visit.patientId, id) : undefined
  const [done] = await db
    .update(encounter)
    .set({
      status: 'finalised',
      finalisedAt: sql`now()`,
      finalisedBy: actor.id,
      endedAt: sql`now()`,
      careRelationshipId,
    })
    .where(eq(encounter.id, id))
    .returning({ version: encounter.version })
  if (!done) throw new Error('the locked visit was not updated')
  await turnDone(visit)
  return { status: 'changed', version: done.version }
}

/**
 * The care relationship issuing a prescription rests on (CR-4, AC-14; spec #41, "Modules and direction"): the renewal
 * Complete visit uses, for the patient of a visit that is not cancelled, draft or completed. The visit is locked
 * before the relationship, the order Complete visit takes them in. Its id, or undefined when there is no such visit.
 */
export async function renewVisitCareRelationship(visitId: string): Promise<string | undefined> {
  const { db } = practiceContext()
  const [visit] = await db
    .select({ patientId: encounter.patientId })
    .from(encounter)
    .where(and(eq(encounter.id, visitId), ne(encounter.status, 'discarded')))
    .for('update')
  return visit && renewCareRelationship(visit.patientId, visitId)
}

export type CancelOutcome =
  | ChangeOutcome
  /** The visit's invoice is issued: the cancel is refused, and the request's rollback keeps the visit as it was. */
  | { status: 'invoiced' }

/**
 * Cancel a draft visit opened by mistake (spec #18: Cancel visit): it is discarded, and a completed one is frozen. The
 * visit is locked against the version the person read, then its draft prescription cancelled with it, through the
 * Prescription & Dispensing module's public interface (#43; spec #41, story 71); one that is issued is the database's
 * refusal (vetora.visit_has_medicines), and so is something given (vetora.visit_has_administrations). Whoever it was
 * goes back to the Queue, and a house call to its appointment (#81). Then billing is asked, through its public interface,
 * to discard the visit's draft invoice (#25); when the invoice is issued billing refuses, and so does the cancel.
 */
export async function cancelEncounter(id: string, version: number): Promise<CancelOutcome> {
  const { db } = practiceContext()
  const [visit] = await db
    .select({
      status: encounter.status,
      version: encounter.version,
      arrivalId: encounter.arrivalId,
      appointmentId: encounter.appointmentId,
    })
    .from(encounter)
    .where(eq(encounter.id, id))
    .for('update')
  if (!visit || visit.status === 'discarded') return { status: 'missing' }
  if (visit.version !== version) return { status: 'stale' }
  await cancelDraftPrescription(id)
  const [cancelled] = await db
    .update(encounter)
    .set({ status: 'discarded' })
    .where(eq(encounter.id, id))
    .returning({ version: encounter.version })
  if (!cancelled) throw new Error('the locked visit was not updated')
  await turnUndone(visit)
  if ((await discardVisitInvoice(id)) === 'issued') return { status: 'invoiced' }
  return { status: 'changed', version: cancelled.version }
}

/**
 * The visits started today at the request's location, newest first (spec #18: Visits today), the day being the
 * practice's, in its time zone: the range from its midnight to the next, so a visit just after midnight there, still
 * the day before in UTC, is today's. Cancelled visits are left out.
 */
export async function visitsToday() {
  const { db, location } = practiceContext()
  const zone = sql`(select ${practiceSettings.timeZone} from ${practiceSettings})`
  const day = await readPracticeToday()
  const visits = await db
    .select({
      id: encounter.id,
      status: encounter.status,
      startedAt: encounter.startedAt,
      patientId: encounter.patientId,
      clientId: encounter.clientId,
      veterinarianId: encounter.veterinarianId,
      veterinarianName: staffMember.displayName,
    })
    .from(encounter)
    .innerJoin(staffMember, eq(staffMember.id, encounter.veterinarianId))
    .where(
      and(
        eq(encounter.locationId, location.id),
        ne(encounter.status, 'discarded'),
        sql`${encounter.startedAt} >= (${day}::date::timestamp at time zone ${zone})`,
        sql`${encounter.startedAt} < ((${day}::date + 1)::timestamp at time zone ${zone})`,
      ),
    )
    .orderBy(desc(encounter.startedAt), desc(encounter.id))
  return {
    day,
    visits: visits.map(({ veterinarianId, veterinarianName, status, ...visit }) => ({
      ...visit,
      status: status as 'draft' | 'finalised',
      veterinarian: { id: veterinarianId, displayName: veterinarianName },
    })),
  }
}

/**
 * Whether each visit is completed, its client and its vet, by id: what the controlled drug register (RX-2; #56) and a
 * vaccination certificate (#98) say of it.
 */
export async function visitsById(ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, { completed: boolean; clientId: string; veterinarianName: string }>()
  const { db } = practiceContext()
  const rows = await db
    .select({
      id: encounter.id,
      status: encounter.status,
      clientId: encounter.clientId,
      veterinarianName: staffMember.displayName,
    })
    .from(encounter)
    .innerJoin(staffMember, eq(staffMember.id, encounter.veterinarianId))
    .where(inArray(encounter.id, [...ids]))
  return new Map(rows.map(({ id, status, ...visit }) => [id, { completed: status === 'finalised', ...visit }]))
}
