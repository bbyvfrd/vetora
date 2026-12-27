import { and, asc, eq, sql } from 'drizzle-orm'
import { violatedKeyOf } from '../../platform/db/errors.js'
import { FIRST_ROOM } from '../../platform/db/new-location.js'
import { staffMember } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { appointmentType, RESOURCE_ROOM_NAME, resource } from './schema.js'

/** What appointments are booked with (spec #79; ADR 0015): the vets, the location's rooms, and the types (RS-2). */

/** A staff member who can be booked: active, and a vet. */
const isVeterinarian = () => and(eq(staffMember.active, true), sql`'veterinarian' = any(${staffMember.roles})`)

/** Whether somebody is a vet of the practice who can be booked and waited for. */
export async function activeVet(id: string): Promise<boolean> {
  const { db } = practiceContext()
  const found = await db
    .select({ id: staffMember.id })
    .from(staffMember)
    .where(and(eq(staffMember.id, id), isVeterinarian()))
  return found.length > 0
}

/** The active vets, the rooms of the request's location, and every type, as they are offered. */
export async function scheduleSetup() {
  const { db, location } = practiceContext()
  const [veterinarians, rooms, types] = await Promise.all([
    db
      .select({ id: staffMember.id, displayName: staffMember.displayName })
      .from(staffMember)
      .where(isVeterinarian())
      .orderBy(asc(staffMember.displayName), asc(staffMember.id)),
    db
      .select({ id: resource.id, name: sql<string>`${resource.name}`, active: resource.active })
      .from(resource)
      .where(and(eq(resource.kind, 'room'), eq(resource.locationId, location.id)))
      .orderBy(asc(resource.name), asc(resource.id)),
    db.select().from(appointmentType).orderBy(asc(appointmentType.sort), asc(appointmentType.id)),
  ])
  return {
    veterinarians,
    rooms,
    types: types.map((type) => ({
      id: type.id,
      name: { az: type.nameAz, ru: type.nameRu, en: type.nameEn },
      durationMinutes: type.durationMin,
      needsRoom: type.requiredResourceKinds.includes('room'),
      category: categoryOf(type.category),
      houseCall: type.houseCall,
      active: type.active,
    })),
  }
}

/** A type's colour, one of the four its check allows, or none. */
export const categoryOf = (category: number | null) => category as 1 | 2 | 3 | 4 | null

/** Add a room to the request's location, or rename it, or stop or start booking it; what is booked in it stays. */
export async function saveRoom({ id, name, active }: { id: string; name: string; active: boolean }) {
  const { db, location } = practiceContext()
  try {
    const saved = await db
      .insert(resource)
      .values({ id, kind: 'room', locationId: location.id, name, active })
      .onConflictDoUpdate({
        target: resource.id,
        set: { name, active },
        setWhere: and(eq(resource.kind, 'room'), eq(resource.locationId, location.id)),
      })
      .returning({ id: resource.id })
    return saved.length > 0 ? ('saved' as const) : ('taken' as const)
  } catch (error) {
    if (violatedKeyOf(error) === RESOURCE_ROOM_NAME) return 'name-taken' as const
    throw error
  }
}

/** Change a type for the appointments booked from now on (RS-2); a house call never takes a room. */
export async function changeType(input: { id: string; durationMinutes: number; needsRoom: boolean; active: boolean }) {
  const { db } = practiceContext()
  const [type] = await db.select().from(appointmentType).where(eq(appointmentType.id, input.id)).for('update')
  if (!type) return 'missing' as const
  if (type.houseCall && input.needsRoom) return 'house-call' as const
  await db
    .update(appointmentType)
    .set({
      durationMin: input.durationMinutes,
      requiredResourceKinds: input.needsRoom ? ['provider', 'room'] : ['provider'],
      active: input.active,
    })
    .where(eq(appointmentType.id, input.id))
  return 'saved' as const
}

/** The room a new location starts with, so that an appointment that takes one can be booked. */
export async function addFirstRoom(locationId: string): Promise<void> {
  await practiceContext().db.insert(resource).values({ locationId, kind: 'room', name: FIRST_ROOM })
}
