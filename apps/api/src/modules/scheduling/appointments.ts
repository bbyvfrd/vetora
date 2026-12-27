import { and, asc, desc, eq, gte, inArray, lte, ne, or, sql } from 'drizzle-orm'
import { isExpected } from '../../platform/db/domains.js'
import { practiceDayOf, practiceSettings, practiceToday, staffMember } from '../../platform/db/platform-tables.js'
import { readPracticeToday } from '../../platform/practice-day.js'
import { practiceContext } from '../../platform/request-context.js'
import { type ClaimRefusal, claimFor, releaseClaims } from './claims.js'
import { appointment, appointmentType, resource, resourceBooking } from './schema.js'
import { categoryOf } from './setup.js'

/**
 * Appointments (spec #79; ADR 0015; #80): booked, planned again, confirmed, cancelled or missed, and read by day.
 * Everything runs in the request's transaction, as the actor. The database holds the rules whatever this code does: no
 * double booking (RS-1), what the type asks for (RS-2, assert_booking()), and which status follows which (check_move()).
 */

/** What an appointment is, whoever it is for: the day and the time on the practice's clock. */
export type Plan = {
  typeId: string
  veterinarianId: string
  day: string
  time: string
  roomId: string | null
  reason: string
  notes: string
}

export type PlanRefusal = ClaimRefusal | { field: 'typeId'; code: 'not_offered' } | { field: 'day'; code: 'past' }

/** Blank text is no text. */
export const textOrNull = (value: string) => (value === '' ? null : value)

const zone = () => sql`(select ${practiceSettings.timeZone} from ${practiceSettings})`

/** When the plan's day and time begin where the practice is. */
async function startOf({ day, time }: Plan): Promise<Date> {
  const { db } = practiceContext()
  const { rows } = await db.execute<{ starts: string }>(
    sql`select ((${day}::date + ${time}::time) at time zone ${zone()})::timestamptz::text as starts`,
  )
  const starts = rows[0]?.starts
  if (!starts) throw new Error('the practice has no settings row to read its time zone from')
  return new Date(starts)
}

/** The plan's span by its type today, and whether it takes a room; or why it cannot be booked. */
async function spanOf(plan: Plan, bookedTypeId?: string) {
  const { db } = practiceContext()
  const [type] = await db.select().from(appointmentType).where(eq(appointmentType.id, plan.typeId))
  // A type no longer offered can still be rescheduled by whoever has it.
  if (!type || !(type.active || type.id === bookedTypeId)) {
    return { refused: { field: 'typeId', code: 'not_offered' } } as const
  }
  if (plan.day < (await readPracticeToday())) return { refused: { field: 'day', code: 'past' } } as const
  const startsAt = await startOf(plan)
  const endsAt = new Date(startsAt.getTime() + type.durationMin * 60_000)
  return { startsAt, endsAt, needsRoom: type.requiredResourceKinds.includes('room') }
}

export type BookOutcome =
  | { status: 'booked' | 'existing'; version: number }
  | { status: 'refused'; refused: PlanRefusal }
  /** The id is another appointment, or this one asked for otherwise: the first try went through as it was then. */
  | { status: 'taken' }

/**
 * Book an appointment for a registered client and patient at the request's location, claiming the vet and a room (RS-1).
 * The same id again changes nothing: asked for the same it answers the appointment as it stands, else it is refused.
 */
export async function bookAppointment(
  input: Plan & { id: string; clientId: string; patientId: string },
): Promise<BookOutcome> {
  const { db, location } = practiceContext()
  const { id, clientId, patientId } = input
  const before = await booked(input)
  if (before) return before
  const span = await spanOf(input)
  if (span.refused) return { status: 'refused', refused: span.refused }
  const [written] = await db
    .insert(appointment)
    .values({
      id,
      locationId: location.id,
      clientId,
      patientId,
      appointmentTypeId: input.typeId,
      startsAt: span.startsAt,
      endsAt: span.endsAt,
      reason: textOrNull(input.reason),
      notes: textOrNull(input.notes),
    })
    .onConflictDoNothing({ target: appointment.id })
    .returning({ version: appointment.version })
  // The same request at the same moment was first.
  if (!written) return (await booked(input)) ?? { status: 'taken' }
  const refused = await claimFor(id, span, { ...input, needsRoom: span.needsRoom })
  return refused ? { status: 'refused', refused } : { status: 'booked', version: written.version }
}

/** What is booked under the id already, when it is what is asked for; undefined when nothing is. */
async function booked(input: Plan & { id: string; clientId: string; patientId: string }) {
  const { db } = practiceContext()
  const [stored] = await db.select().from(appointment).where(eq(appointment.id, input.id))
  if (!stored) return undefined
  const same =
    stored.patientId === input.patientId &&
    stored.clientId === input.clientId &&
    stored.reason === textOrNull(input.reason) &&
    stored.notes === textOrNull(input.notes) &&
    !(await isMoved(stored, input))
  return same ? ({ status: 'existing', version: stored.version } as const) : ({ status: 'taken' } as const)
}

/** Whether a plan asks for another type, time, vet or room than the appointment has; no room asked for is any room. */
async function isMoved(stored: typeof appointment.$inferSelect, plan: Plan): Promise<boolean> {
  const claimed = (await claimsOf([stored.id])).get(stored.id)
  return (
    plan.typeId !== stored.appointmentTypeId ||
    (await startOf(plan)).getTime() !== stored.startsAt.getTime() ||
    plan.veterinarianId !== claimed?.veterinarian?.id ||
    (plan.roomId !== null && plan.roomId !== claimed.room?.id)
  )
}

export type AppointmentChange =
  | { status: 'changed'; version: number }
  | { status: 'missing' }
  | { status: 'stale' }
  /** Somebody has arrived for it, or it is over: it no longer changes this way. */
  | { status: 'closed' }

/** The appointment at the request's location, locked, against the version the person read, while nobody has come for it. */
async function lockExpected(id: string, version: number) {
  const { db, location } = practiceContext()
  const [row] = await db
    .select()
    .from(appointment)
    .where(and(eq(appointment.id, id), eq(appointment.locationId, location.id)))
    .for('update')
  if (!row) return { refused: { status: 'missing' } } as const
  if (row.version !== version) return { refused: { status: 'stale' } } as const
  if (!isExpected(row.status)) return { refused: { status: 'closed' } } as const
  return { row }
}

/**
 * Give an appointment another type, vet, day, time, room, reason or notes. When only the words change the claims are
 * left as they were booked; otherwise they are made again by what the type is today (RS-2). Its status stays.
 */
export async function planAppointment(
  id: string,
  version: number,
  plan: Plan,
): Promise<AppointmentChange | { status: 'refused'; refused: PlanRefusal }> {
  const locked = await lockExpected(id, version)
  if (locked.refused) return locked.refused
  const words = { reason: textOrNull(plan.reason), notes: textOrNull(plan.notes) }
  if (!(await isMoved(locked.row, plan))) return update(id, words)
  const span = await spanOf(plan, locked.row.appointmentTypeId)
  if (span.refused) return { status: 'refused', refused: span.refused }
  const changed = await update(id, {
    ...words,
    appointmentTypeId: plan.typeId,
    startsAt: span.startsAt,
    endsAt: span.endsAt,
  })
  await releaseClaims(id)
  const refused = await claimFor(id, span, { ...plan, needsRoom: span.needsRoom })
  if (refused) return { status: 'refused', refused }
  return changed
}

/** Write to the locked appointment; its new version. */
async function update(id: string, values: Partial<typeof appointment.$inferInsert>): Promise<AppointmentChange> {
  const { db } = practiceContext()
  const [row] = await db
    .update(appointment)
    .set(values)
    .where(eq(appointment.id, id))
    .returning({ version: appointment.version })
  if (!row) throw new Error('the locked appointment was not updated')
  return { status: 'changed', version: row.version }
}

/** The client says they will come. Confirming a confirmed one changes nothing. */
export async function confirmAppointment(id: string, version: number): Promise<AppointmentChange> {
  const locked = await lockExpected(id, version)
  if (locked.refused) return locked.refused
  if (locked.row.status === 'confirmed') return { status: 'changed', version: locked.row.version }
  return update(id, { status: 'confirmed' })
}

/** Cancel an appointment and free the vet and the room. */
export async function cancelAppointment(id: string, version: number): Promise<AppointmentChange> {
  const locked = await lockExpected(id, version)
  if (locked.refused) return locked.refused
  await releaseClaims(id)
  return update(id, { status: 'cancelled' })
}

/** The client did not come: only once the appointment has begun. */
export async function markNoShow(id: string, version: number): Promise<AppointmentChange | { status: 'to-come' }> {
  const locked = await lockExpected(id, version)
  if (locked.refused) return locked.refused
  const { db } = practiceContext()
  const [begun] = await db
    .select({ id: appointment.id })
    .from(appointment)
    .where(and(eq(appointment.id, id), sql`${appointment.startsAt} <= now()`))
  if (!begun) return { status: 'to-come' }
  await releaseClaims(id)
  return update(id, { status: 'no_show' })
}

type Claimed = { veterinarian?: { id: string; displayName: string }; room?: { id: string; name: string } }

/** The vet and the room of each appointment: what it claims, or what one that is over had claimed last for its time. */
async function claimsOf(ids: readonly string[]): Promise<Map<string, Claimed>> {
  const claims = new Map<string, Claimed>()
  if (ids.length === 0) return claims
  const { db } = practiceContext()
  const rows = await db
    .select({
      appointmentId: resourceBooking.claimantId,
      resourceId: resource.id,
      name: resource.name,
      staffId: staffMember.id,
      staffName: staffMember.displayName,
    })
    .from(resourceBooking)
    .innerJoin(resource, eq(resource.id, resourceBooking.resourceId))
    .innerJoin(appointment, eq(appointment.id, resourceBooking.claimantId))
    .leftJoin(staffMember, eq(staffMember.id, resource.staffMemberId))
    .where(
      and(
        eq(resourceBooking.claimantKind, 'appointment'),
        inArray(resourceBooking.claimantId, [...ids]),
        or(
          eq(resourceBooking.status, 'active'),
          and(
            inArray(appointment.status, ['cancelled', 'no_show']),
            sql`${resourceBooking.period} = tstzrange(${appointment.startsAt}, ${appointment.endsAt})`,
          ),
        ),
      ),
    )
    .orderBy(desc(resourceBooking.id))
  for (const row of rows) {
    const claimed = claims.get(row.appointmentId) ?? {}
    claims.set(row.appointmentId, claimed)
    if (row.staffId && row.staffName) claimed.veterinarian ??= { id: row.staffId, displayName: row.staffName }
    else if (row.name) claimed.room ??= { id: row.resourceId, name: row.name }
  }
  return claims
}

/** Appointments with their type, vet and room, as `where` selects them, by start. */
async function read(where: ReturnType<typeof and>) {
  const { db } = practiceContext()
  const rows = await db
    .select({ booked: appointment, type: appointmentType })
    .from(appointment)
    .innerJoin(appointmentType, eq(appointmentType.id, appointment.appointmentTypeId))
    .where(where)
    .orderBy(asc(appointment.startsAt), asc(appointment.id))
  const claims = await claimsOf(rows.map(({ booked }) => booked.id))
  return rows.map(({ booked, type }) => {
    const { veterinarian, room } = claims.get(booked.id) ?? {}
    // assert_booking() lets no appointment commit without its vet, and this product books none without a patient.
    if (!veterinarian || !booked.patientId) throw new Error('an appointment has no vet or no patient')
    return {
      id: booked.id,
      status: booked.status,
      version: booked.version,
      startsAt: booked.startsAt,
      endsAt: booked.endsAt,
      type: {
        id: type.id,
        name: { az: type.nameAz, ru: type.nameRu, en: type.nameEn },
        category: categoryOf(type.category),
        houseCall: type.houseCall,
      },
      clientId: booked.clientId,
      patientId: booked.patientId,
      veterinarian,
      room: room ?? null,
      reason: booked.reason ?? '',
      notes: booked.notes ?? '',
    }
  })
}

/** The appointments of the request's location from one day to another, both included, but the cancelled ones. */
export async function appointmentsBetween(from: string, to: string) {
  const { location } = practiceContext()
  const day = practiceDayOf(sql`${appointment.startsAt}`)
  return read(
    and(
      eq(appointment.locationId, location.id),
      ne(appointment.status, 'cancelled'),
      gte(day, sql`${from}::date`),
      lte(day, sql`${to}::date`),
    ),
  )
}

/** One appointment of the request's location; undefined when there is none. */
export async function readAppointment(id: string) {
  const { location } = practiceContext()
  const [found] = await read(and(eq(appointment.id, id), eq(appointment.locationId, location.id)))
  return found
}

/** What a patient is booked for from today on, or waits for, wherever it is, the next first (#84). */
export async function appointmentsOf(patientId: string) {
  const day = practiceDayOf(sql`${appointment.startsAt}`)
  return read(
    and(
      eq(appointment.patientId, patientId),
      inArray(appointment.status, ['unconfirmed', 'confirmed', 'waiting']),
      gte(day, practiceToday()),
    ),
  )
}

/** Appointments by id, for the Queue. */
export async function appointmentsById(ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, Awaited<ReturnType<typeof read>>[number]>()
  const rows = await read(inArray(appointment.id, [...ids]))
  return new Map(rows.map((row) => [row.id, row]))
}

/**
 * When appointments are and what became of them, by id, wherever they are (#93: what a due item is booked for):
 * `lapsed` once the day is over and nobody was seen, whether or not somebody marked it a no-show.
 */
export async function appointmentStates(ids: readonly string[]) {
  const { db } = practiceContext()
  const rows =
    ids.length === 0
      ? []
      : await db
          .select({
            id: appointment.id,
            status: appointment.status,
            startsAt: appointment.startsAt,
            isPast: sql<boolean>`${practiceDayOf(sql`${appointment.startsAt}`)} < ${practiceToday()}`,
          })
          .from(appointment)
          .where(inArray(appointment.id, [...ids]))
  return new Map(
    rows.map(({ id, isPast, ...row }) => [
      id,
      { ...row, lapsed: isPast && (isExpected(row.status) || row.status === 'waiting') },
    ]),
  )
}
