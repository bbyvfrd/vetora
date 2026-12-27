import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm'
import { APPOINTMENT_STATUSES, isExpected } from '../../platform/db/domains.js'
import { practiceDayOf, practiceToday, staffMember } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { appointmentsById, textOrNull } from './appointments.js'
import { appointment, appointmentType, arrival, PRIORITIES } from './schema.js'
import { activeVet } from './setup.js'

/**
 * The Queue (spec #79; ADR 0015; #81): a client and patient arrive, wait, are taken in by a vet, and are done or left.
 * An appointment follows its arrival (SC-1: neither is the visit). Locks are taken appointment first, then arrival.
 */

export type CheckInOutcome =
  | { status: 'checked-in' }
  /** A death of the patient is recorded (PT-4). */
  | { status: 'deceased' }
  /** No such appointment at the location, or no such vet. */
  | { status: 'missing' | 'no-vet' }
  /** Somebody arrived for the appointment already, or it is over, of another day, or a house call. */
  | { status: 'closed' }
  /** The patient is in the Queue already, under another arrival. */
  | { status: 'waiting' }
  /** The id is another arrival, or this one checked in otherwise: the first try went through as it was then. */
  | { status: 'taken' }

/** The states of an appointment whose visit has not begun. */
const TO_COME = APPOINTMENT_STATUSES.filter((status) => isExpected(status) || status === 'waiting')

/** Whether no death of the patient is recorded, which the Patient module says (PT-4). */
type IsAlive = (patientId: string) => Promise<boolean>

/** An appointment is kept on its own day: another day's is rescheduled first. */
const isToday = () => sql<boolean>`${practiceDayOf(sql`${appointment.startsAt}`)} = ${practiceToday()}`

/** Whether the patient waits at the request's location already, under another arrival than this. */
async function isWaiting(patientId: string | null, id: string): Promise<boolean> {
  if (!patientId) return false
  const { db, location } = practiceContext()
  const found = await db
    .select({ id: arrival.id })
    .from(arrival)
    .where(
      and(
        eq(arrival.patientId, patientId),
        eq(arrival.locationId, location.id),
        eq(arrival.status, 'waiting'),
        ne(arrival.id, id),
      ),
    )
    .limit(1)
  return found.length > 0
}

/** Whether the id is an arrival already, and the same one: a retry. */
async function retried(id: string, isSame: (row: typeof arrival.$inferSelect) => boolean) {
  const { db } = practiceContext()
  const [row] = await db.select().from(arrival).where(eq(arrival.id, id))
  if (!row) return undefined
  return { status: isSame(row) ? ('checked-in' as const) : ('taken' as const) }
}

/** The client of an appointment is here: it waits, for the vet it is booked with. */
export async function checkInBooked(id: string, appointmentId: string, isAlive: IsAlive): Promise<CheckInOutcome> {
  const { db, location } = practiceContext()
  const [found] = await db
    .select({ booked: appointment, today: isToday() })
    .from(appointment)
    .where(and(eq(appointment.id, appointmentId), eq(appointment.locationId, location.id)))
    .for('update')
  const again = await retried(id, (row) => row.appointmentId === appointmentId)
  if (again) return again
  if (!found) return { status: 'missing' }
  const { booked, today } = found
  const details = (await appointmentsById([appointmentId])).get(appointmentId)
  if (!details || details.type.houseCall || !today || !isExpected(booked.status)) return { status: 'closed' }
  if (booked.patientId && !(await isAlive(booked.patientId))) return { status: 'deceased' }
  if (await isWaiting(booked.patientId, id)) return { status: 'waiting' }
  await db.insert(arrival).values({
    id,
    locationId: location.id,
    clientId: booked.clientId,
    patientId: booked.patientId,
    appointmentId,
    assignedToId: details.veterinarian.id,
    kind: 'booked',
    priority: PRIORITIES.booked,
  })
  await db.update(appointment).set({ status: 'waiting' }).where(eq(appointment.id, appointmentId))
  return { status: 'checked-in' }
}

type Unbooked = {
  id: string
  clientId: string
  patientId: string
  kind: 'walk_in' | 'emergency'
  veterinarianId: string | null
  reason: string
}

/** Somebody came without an appointment, for the vet they name or for whoever is free. */
export async function checkInUnbooked(input: Unbooked): Promise<CheckInOutcome> {
  const { db, location } = practiceContext()
  const reason = textOrNull(input.reason)
  const again = () =>
    retried(
      input.id,
      (row) =>
        row.patientId === input.patientId &&
        row.clientId === input.clientId &&
        row.appointmentId === null &&
        row.kind === input.kind &&
        row.assignedToId === input.veterinarianId &&
        row.reason === reason,
    )
  const before = await again()
  if (before) return before
  if (await isWaiting(input.patientId, input.id)) return { status: 'waiting' }
  if (input.veterinarianId && !(await activeVet(input.veterinarianId))) return { status: 'no-vet' }
  const written = await db
    .insert(arrival)
    .values({
      id: input.id,
      locationId: location.id,
      clientId: input.clientId,
      patientId: input.patientId,
      assignedToId: input.veterinarianId,
      kind: input.kind,
      priority: PRIORITIES[input.kind],
      reason,
    })
    .onConflictDoNothing({ target: arrival.id })
    .returning({ id: arrival.id })
  // The same request at the same moment was first.
  return written.length > 0 ? { status: 'checked-in' } : ((await again()) ?? { status: 'taken' })
}

/** The arrival at the request's location, locked after its appointment. */
async function lockArrival(id: string) {
  const { db, location } = practiceContext()
  const here = and(eq(arrival.id, id), eq(arrival.locationId, location.id))
  const [known] = await db.select({ appointmentId: arrival.appointmentId }).from(arrival).where(here)
  if (!known) return undefined
  if (known.appointmentId) {
    await db
      .select({ id: appointment.id })
      .from(appointment)
      .where(eq(appointment.id, known.appointmentId))
      .for('update')
  }
  const [row] = await db.select().from(arrival).where(here).for('update')
  return row
}

const setAppointment = async (
  appointmentId: string | null,
  status: 'confirmed' | 'waiting' | 'in_progress' | 'completed',
) => {
  if (!appointmentId) return
  await practiceContext().db.update(appointment).set({ status }).where(eq(appointment.id, appointmentId))
}

/**
 * Whoever waited has gone, or was checked in by mistake: out of the Queue, their appointment confirmed again, to be
 * rescheduled, cancelled or marked a no-show. Leaving twice changes nothing.
 */
export async function leaveQueue(id: string): Promise<'left' | 'missing' | 'seen'> {
  const { db } = practiceContext()
  const row = await lockArrival(id)
  if (!row) return 'missing'
  if (row.status === 'left') return 'left'
  if (row.status !== 'waiting') return 'seen'
  await db.update(arrival).set({ status: 'left' }).where(eq(arrival.id, id))
  await setAppointment(row.appointmentId, 'confirmed')
  return 'left'
}

/**
 * Who waits at the request's location, in the order they are seen: emergencies first, then as they came. Whoever was
 * left in it yesterday is still there, for somebody to take out.
 */
export async function queue() {
  const { db, location } = practiceContext()
  const rows = await db
    .select({ row: arrival, veterinarianName: staffMember.displayName })
    .from(arrival)
    .leftJoin(staffMember, eq(staffMember.id, arrival.assignedToId))
    .where(and(eq(arrival.locationId, location.id), eq(arrival.status, 'waiting')))
    .orderBy(asc(arrival.priority), asc(arrival.arrivedAt), asc(arrival.id))
  const appointments = await appointmentsById(rows.flatMap(({ row }) => row.appointmentId ?? []))
  return rows.map(({ row, veterinarianName }) => {
    const booked = row.appointmentId ? appointments.get(row.appointmentId) : undefined
    if (!row.patientId) throw new Error('an arrival has no patient')
    return {
      id: row.id,
      kind: row.kind,
      arrivedAt: row.arrivedAt,
      clientId: row.clientId,
      patientId: row.patientId,
      veterinarian:
        row.assignedToId && veterinarianName ? { id: row.assignedToId, displayName: veterinarianName } : null,
      reason: booked?.reason ?? row.reason ?? '',
      appointment: booked ? { id: booked.id, startsAt: booked.startsAt, type: booked.type.name } : null,
    }
  })
}

/** An arrival at the request's location that has not been seen: whom a weight is taken of; undefined when there is none. */
export async function waitingArrival(id: string) {
  const { db, location } = practiceContext()
  const [row] = await db
    .select({ patientId: arrival.patientId })
    .from(arrival)
    .where(and(eq(arrival.id, id), eq(arrival.locationId, location.id), eq(arrival.status, 'waiting')))
  return row?.patientId ? { patientId: row.patientId } : undefined
}

/** The arrival waiting or in the room for an appointment; null when nobody has come. */
export async function arrivalOf(appointmentId: string): Promise<string | null> {
  const { db } = practiceContext()
  const [row] = await db
    .select({ id: arrival.id })
    .from(arrival)
    .where(and(eq(arrival.appointmentId, appointmentId), sql`${arrival.status} <> 'left'`))
  return row?.id ?? null
}

/**
 * What is booked for the patient and where they wait go with them to their new owner (PT-1), at every location, so the
 * visit that follows is the new owner's. Appointments are taken before arrivals, as everywhere here.
 */
export async function giveToOwner(patientId: string, clientId: string): Promise<void> {
  const { db } = practiceContext()
  await db
    .update(appointment)
    .set({ clientId })
    .where(and(eq(appointment.patientId, patientId), inArray(appointment.status, TO_COME)))
  await db
    .update(arrival)
    .set({ clientId })
    .where(and(eq(arrival.patientId, patientId), eq(arrival.status, 'waiting')))
}

/** What a visit starts from: whose it is, what it came from, and what they said they come for. */
export type Turn = {
  clientId: string
  patientId: string
  arrivalId: string | null
  appointmentId: string | null
  reason: string | null
}

/** Take somebody out of the Queue into the room, as the actor; undefined when they are not waiting. */
export async function callIn(id: string): Promise<Turn | undefined> {
  const { db, actor } = practiceContext()
  const row = await lockArrival(id)
  if (row?.status !== 'waiting' || !row.patientId) return undefined
  await db
    .update(arrival)
    .set({ status: 'in_room', calledAt: sql`now()`, calledBy: actor.id })
    .where(eq(arrival.id, id))
  await setAppointment(row.appointmentId, 'in_progress')
  const booked = row.appointmentId ? (await appointmentsById([row.appointmentId])).get(row.appointmentId) : undefined
  return {
    clientId: row.clientId,
    patientId: row.patientId,
    arrivalId: id,
    appointmentId: row.appointmentId,
    reason: booked ? booked.reason || null : row.reason,
  }
}

/** Begin a house call from its appointment, for which nobody arrives; undefined when it is not one of today, is over, or is of a dead patient. */
export async function beginHouseCall(appointmentId: string, isAlive: IsAlive): Promise<Turn | undefined> {
  const { db, location } = practiceContext()
  const [row] = await db
    .select({ booked: appointment, houseCall: appointmentType.houseCall, today: isToday() })
    .from(appointment)
    .innerJoin(appointmentType, eq(appointmentType.id, appointment.appointmentTypeId))
    .where(and(eq(appointment.id, appointmentId), eq(appointment.locationId, location.id)))
    .for('update', { of: appointment })
  if (!row?.houseCall || !row.today || !row.booked.patientId || !isExpected(row.booked.status)) return undefined
  if (!(await isAlive(row.booked.patientId))) return undefined
  await setAppointment(appointmentId, 'in_progress')
  const { clientId, patientId, reason } = row.booked
  return { clientId, patientId, arrivalId: null, appointmentId, reason }
}

/**
 * A client and patient who go straight in: the arrival they already wait under, or one of their own, in the room at
 * once. What is said now of why they came stands over what was said before.
 */
export async function walkStraightIn(
  who: { clientId: string; patientId: string },
  said: { kind: Unbooked['kind']; reason: string },
): Promise<Turn> {
  const { db, location, actor } = practiceContext()
  const [waiting] = await db
    .select({ id: arrival.id })
    .from(arrival)
    .where(
      and(
        eq(arrival.locationId, location.id),
        eq(arrival.patientId, who.patientId),
        eq(arrival.clientId, who.clientId),
        eq(arrival.status, 'waiting'),
      ),
    )
    .orderBy(asc(arrival.arrivedAt))
    .limit(1)
  const reason = textOrNull(said.reason)
  const turn = waiting && (await callIn(waiting.id))
  if (turn) return { ...turn, reason: reason ?? turn.reason }
  const [row] = await db
    .insert(arrival)
    .values({
      ...who,
      locationId: location.id,
      kind: said.kind,
      priority: PRIORITIES[said.kind],
      reason,
      assignedToId: actor.id,
      status: 'in_room',
      calledAt: sql`now()`,
      calledBy: actor.id,
    })
    .returning({ id: arrival.id })
  if (!row) throw new Error('the arrival was not written')
  return { ...who, arrivalId: row.id, appointmentId: null, reason }
}

/** What a visit came from, as the visit keeps it. */
type Origin = { arrivalId: string | null; appointmentId: string | null }

/** The visit is completed: whoever came for it was seen, and the appointment is done. */
export async function turnDone({ arrivalId, appointmentId }: Origin): Promise<void> {
  const { db } = practiceContext()
  await setAppointment(appointmentId, 'completed')
  if (arrivalId) await db.update(arrival).set({ status: 'done' }).where(eq(arrival.id, arrivalId))
}

/** Whether they never waited: walkStraightIn() writes an arrival called in at the moment it came. */
const wentStraightIn = sql`${arrival.calledAt} = ${arrival.arrivedAt}`

/**
 * The draft visit was cancelled: they wait again, and so does their appointment, a house call's being confirmed. Whoever
 * never waited, the visit being started straight away, is put in no Queue.
 */
export async function turnUndone({ arrivalId, appointmentId }: Origin): Promise<void> {
  const { db } = practiceContext()
  await setAppointment(appointmentId, arrivalId ? 'waiting' : 'confirmed')
  if (!arrivalId) return
  await db
    .update(arrival)
    .set({
      status: sql`case when ${wentStraightIn} then 'left' else 'waiting' end`,
      calledAt: sql`case when ${wentStraightIn} then ${arrival.calledAt} end`,
      calledBy: sql`case when ${wentStraightIn} then ${arrival.calledBy} end`,
    })
    .where(eq(arrival.id, arrivalId))
}
