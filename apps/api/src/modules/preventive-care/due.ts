import { and, asc, desc, eq, gte, inArray, isNull, lte, type SQL, sql } from 'drizzle-orm'
import { type APPOINTMENT_STATUSES, OPEN_DUE_STATUSES } from '../../platform/db/domains.js'
import { staffMember } from '../../platform/db/platform-tables.js'
import { readPracticeToday } from '../../platform/practice-day.js'
import { practiceContext } from '../../platform/request-context.js'
import { protocolName } from './protocols.js'
import { dueItem, preventiveProtocol, preventiveRecord } from './schema.js'

/**
 * What an animal is due for (ADR 0017): at most one open item for a protocol, which follows the latest record, and at
 * most one recheck for a visit; and what the front desk did about each (#93).
 */

/** An item nobody has finished yet. */
const isOpen = () => inArray(dueItem.status, [...OPEN_DUE_STATUSES])

/** The last given first; of two given on one day, the last written down. */
export const latestFirst = [desc(preventiveRecord.givenOn), desc(preventiveRecord.createdAt), desc(preventiveRecord.id)]

/** The latest record that stands of an animal under a protocol, which says what is due. */
export async function latestRecord(patientId: string, protocolId: string) {
  const { db } = practiceContext()
  const [latest] = await db
    .select({ id: preventiveRecord.id, nextDueOn: preventiveRecord.nextDueOn })
    .from(preventiveRecord)
    .where(
      and(
        eq(preventiveRecord.patientId, patientId),
        eq(preventiveRecord.protocolId, protocolId),
        isNull(preventiveRecord.removedAt),
      ),
    )
    .orderBy(...latestFirst)
    .limit(1)
  return latest
}

/**
 * Bring what is due under a protocol in line with the records that stand, for an animal the caller holds: what an
 * earlier record had made due is done, what a record taken off had is cancelled, and the latest one's next date is
 * open. An item somebody finished by hand stays finished, unless the latest record was just taken off, which leaves the
 * item's own the latest again (`reopen`).
 */
export async function followLatest(patientId: string, protocolId: string, { reopen = false } = {}): Promise<void> {
  const { db } = practiceContext()
  const latest = await latestRecord(patientId, protocolId)
  const items = await db
    .select({
      id: dueItem.id,
      recordId: dueItem.recordId,
      status: dueItem.status,
      removedAt: preventiveRecord.removedAt,
    })
    .from(dueItem)
    .innerJoin(preventiveRecord, eq(preventiveRecord.id, dueItem.recordId))
    .where(and(eq(dueItem.patientId, patientId), eq(dueItem.protocolId, protocolId)))
  const open = items.find(({ status }) => OPEN_DUE_STATUSES.some((one) => one === status))
  if (open && open.recordId !== latest?.id) {
    await db
      .update(dueItem)
      .set({ status: open.removedAt ? 'cancelled' : 'done' })
      .where(eq(dueItem.id, open.id))
  }
  if (!latest?.nextDueOn) return
  const own = items.find(({ recordId }) => recordId === latest.id)
  if (!own) {
    await db.insert(dueItem).values({ patientId, protocolId, recordId: latest.id, dueOn: latest.nextDueOn })
  } else if (reopen && own.status === 'done') {
    // Whatever was said of it was said before.
    await db
      .update(dueItem)
      .set({ status: 'due', appointmentId: null, handledBy: null, handledAt: null, note: null })
      .where(eq(dueItem.id, own.id))
  }
}

type DueRow = typeof dueItem.$inferSelect
type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number]
type OpenStatus = (typeof OPEN_DUE_STATUSES)[number]

/** What became of an appointment: `lapsed` once its day is over and nobody was seen. */
export type Booking = { status: AppointmentStatus; lapsed: boolean }

/**
 * How an open item stands, given what became of the appointment it is booked for (ADR 0017): due again once that was
 * cancelled, missed, let pass, or is over without it, but a recheck is done once the animal was seen.
 */
export function standingOf(
  item: Pick<DueRow, 'status' | 'protocolId'>,
  booking: Booking | undefined,
): OpenStatus | 'done' {
  const status = OPEN_DUE_STATUSES.find((one) => one === item.status) ?? 'done'
  if (status !== 'booked' || !booking) return status
  if (booking.status === 'completed') return item.protocolId ? 'due' : 'done'
  return booking.lapsed || booking.status === 'cancelled' || booking.status === 'no_show' ? 'due' : 'booked'
}

/** The open items `where` selects, the first due first. How one booked stands is its appointment's to say. */
async function read(where: SQL | undefined) {
  const { db } = practiceContext()
  const rows = await db
    .select({
      item: dueItem,
      protocol: preventiveProtocol,
      handledBy: { id: staffMember.id, displayName: staffMember.displayName },
    })
    .from(dueItem)
    .leftJoin(preventiveProtocol, eq(preventiveProtocol.id, dueItem.protocolId))
    .leftJoin(staffMember, eq(staffMember.id, dueItem.handledBy))
    .where(and(isOpen(), where))
    .orderBy(asc(dueItem.dueOn), asc(dueItem.id))
  return rows.map(({ item, protocol, handledBy }) => ({
    ...item,
    protocol: protocol && protocolName(protocol),
    recheck: item.sourceEncounterId ? { visitId: item.sourceEncounterId, reason: item.reason } : null,
    handled: handledBy && item.handledAt ? { by: handledBy, at: item.handledAt, note: item.note } : null,
  }))
}
export type OpenItem = Awaited<ReturnType<typeof read>>[number]

/** What an animal is due for. */
export const dueOf = (patientId: string) => read(eq(dueItem.patientId, patientId))

/** What the practice's animals are due for from one day to another, both included. */
export const dueBetween = (from: string, until: string) =>
  read(and(gte(dueItem.dueOn, from), lte(dueItem.dueOn, until)))

/** One item; undefined when there is none, or it is finished. */
export async function openItem(id: string): Promise<OpenItem | undefined> {
  const [item] = await read(eq(dueItem.id, id))
  return item
}

/** The recheck a visit asks for. */
export async function recheckOf(visitId: string): Promise<OpenItem | undefined> {
  const [item] = await read(eq(dueItem.sourceEncounterId, visitId))
  return item
}

/** Who says how an item stands, now. */
const handledNow = () => ({ handledBy: practiceContext().actor.id, handledAt: sql`now()` })

/** Say how an open item stands, against the version the person read; its new version, or `stale`. */
export async function markDue(
  { id, version }: { id: string; version: number },
  { status, note }: { status: 'contacted' | 'declined' | 'done'; note: string },
): Promise<number | 'stale'> {
  const { db } = practiceContext()
  const [marked] = await db
    .update(dueItem)
    .set({ status, note: note || null, appointmentId: null, ...handledNow() })
    .where(and(eq(dueItem.id, id), eq(dueItem.version, version), isOpen()))
    .returning({ version: dueItem.version })
  return marked?.version ?? 'stale'
}

/** Whether an item is the patient's, held until the request ends, so two bookings of it take turns. */
export async function holdDue(id: string, patientId: string): Promise<boolean> {
  const { db } = practiceContext()
  const held = await db
    .select({ id: dueItem.id })
    .from(dueItem)
    .where(and(eq(dueItem.id, id), eq(dueItem.patientId, patientId)))
    .for('update')
  return held.length > 0
}

/** Note that an appointment was booked for an open item the caller holds; what was said of it before was of a call. */
export async function bookDue(id: string, appointmentId: string): Promise<void> {
  const { db } = practiceContext()
  await db
    .update(dueItem)
    .set({ status: 'booked', appointmentId, note: null, ...handledNow() })
    .where(eq(dueItem.id, id))
}

/** End a visit's recheck: `cancelled` when it is asked for no more, `done` when the visit it led to is over. */
export async function endRecheck(visitId: string, status: 'cancelled' | 'done'): Promise<void> {
  const { db } = practiceContext()
  await db
    .update(dueItem)
    .set({ status })
    .where(and(eq(dueItem.sourceEncounterId, visitId), isOpen()))
}

/**
 * Ask for a recheck by a day, or change the one the visit asks for, for a patient the caller holds: a visit has one at
 * most. What was said of it, and what it is booked for, stay.
 */
export async function askRecheck(
  visit: { id: string; patientId: string },
  { dueOn, reason }: { dueOn: string; reason: string },
): Promise<'asked' | 'past'> {
  const { db } = practiceContext()
  const before = await recheckOf(visit.id)
  if (dueOn !== before?.dueOn && dueOn < (await readPracticeToday())) return 'past'
  const values = { dueOn, reason: reason || null }
  if (before) await db.update(dueItem).set(values).where(eq(dueItem.id, before.id))
  else await db.insert(dueItem).values({ patientId: visit.patientId, sourceEncounterId: visit.id, ...values })
  return 'asked'
}
