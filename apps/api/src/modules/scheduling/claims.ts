import { and, asc, eq, inArray, type SQL, sql } from 'drizzle-orm'
import { practiceContext } from '../../platform/request-context.js'
import { resource, resourceBooking } from './schema.js'
import { activeVet } from './setup.js'

/**
 * The claims an appointment makes on a vet and a room (RS-1; ADR 0015). Whatever may be claimed is locked first, the vet
 * and then the rooms by id, so two bookings of the same moment take turns: the second reads what the first took, says
 * what stands in its way, and takes another room when there is one. The exclusion constraint holds whatever this does.
 */

/** What stands in the way of a claim: the vet or the room, and why. */
export type ClaimRefusal =
  | { field: 'veterinarianId'; code: 'taken' | 'not_offered' }
  | { field: 'roomId'; code: 'taken' | 'none_free' | 'not_offered' }

type Span = { startsAt: Date; endsAt: Date }

const periodOf = ({ startsAt, endsAt }: Span) =>
  sql`tstzrange(${startsAt.toISOString()}::timestamptz, ${endsAt.toISOString()}::timestamptz)`

/** Whether something else has the resource at any moment of the span. */
const isTaken = (span: Span, claimantId: string) =>
  sql<boolean>`exists (select 1 from ${resourceBooking} where ${resourceBooking.resourceId} = ${resource.id} and ${resourceBooking.status} = 'active' and ${resourceBooking.claimantId} <> ${claimantId} and ${resourceBooking.period} && ${periodOf(span)})`

/** The resources `where` selects, locked, then read by name: a read of its own, which sees what was claimed meanwhile. */
async function lockResources(where: SQL | undefined, span: Span, claimantId: string) {
  const { db } = practiceContext()
  const locked = await db
    .select({ id: resource.id })
    .from(resource)
    .where(where)
    .orderBy(asc(resource.id))
    .for('no key update')
  if (locked.length === 0) return []
  return db
    .select({ id: resource.id, taken: isTaken(span, claimantId) })
    .from(resource)
    .where(
      inArray(
        resource.id,
        locked.map(({ id }) => id),
      ),
    )
    .orderBy(asc(resource.name), asc(resource.id))
}

/** The vet as a resource, its row written by the first booking that needs it; undefined when they are no active vet. */
async function vetToClaim(veterinarianId: string, span: Span, claimantId: string) {
  const { db } = practiceContext()
  if (!(await activeVet(veterinarianId))) return undefined
  await db
    .insert(resource)
    .values({ kind: 'provider', staffMemberId: veterinarianId })
    .onConflictDoNothing({ target: resource.staffMemberId })
  const [vet] = await lockResources(eq(resource.staffMemberId, veterinarianId), span, claimantId)
  return vet
}

/** The room asked for, or the first free one by name; undefined when the room asked for is not booked here. */
async function roomToClaim(roomId: string | null, span: Span, claimantId: string) {
  const { location } = practiceContext()
  const rooms = await lockResources(
    and(
      eq(resource.kind, 'room'),
      eq(resource.locationId, location.id),
      eq(resource.active, true),
      roomId ? eq(resource.id, roomId) : undefined,
    ),
    span,
    claimantId,
  )
  return rooms.find((room) => !room.taken) ?? rooms[0]
}

/** Claim one locked resource, which nothing else has then, for the appointment. */
async function claim(resourceId: string, span: Span, claimantId: string): Promise<void> {
  const { db } = practiceContext()
  await db
    .insert(resourceBooking)
    .values({ resourceId, period: periodOf(span), claimantKind: 'appointment', claimantId })
}

/** Release everything the appointment claims: it was cancelled, missed, or is about to claim other time. */
export async function releaseClaims(appointmentId: string): Promise<void> {
  const { db } = practiceContext()
  await db
    .update(resourceBooking)
    .set({ status: 'cancelled' })
    .where(
      and(
        eq(resourceBooking.claimantKind, 'appointment'),
        eq(resourceBooking.claimantId, appointmentId),
        eq(resourceBooking.status, 'active'),
      ),
    )
}

/**
 * Claim the vet and, for a type that takes one, a room, for the appointment; or what stands in the way, after which the
 * request rolls back.
 */
export async function claimFor(
  appointmentId: string,
  span: Span,
  wanted: { veterinarianId: string; needsRoom: boolean; roomId: string | null },
): Promise<ClaimRefusal | undefined> {
  const vet = await vetToClaim(wanted.veterinarianId, span, appointmentId)
  if (!vet) return { field: 'veterinarianId', code: 'not_offered' }
  if (vet.taken) return { field: 'veterinarianId', code: 'taken' }
  await claim(vet.id, span, appointmentId)
  if (!wanted.needsRoom) return undefined
  const room = await roomToClaim(wanted.roomId, span, appointmentId)
  if (!room) return { field: 'roomId', code: wanted.roomId ? 'not_offered' : 'none_free' }
  if (room.taken) return { field: 'roomId', code: wanted.roomId ? 'taken' : 'none_free' }
  await claim(room.id, span, appointmentId)
  return undefined
}
