import { and, eq, sql } from 'drizzle-orm'
import { member, session, staffPin, user } from '../db/control-schema.js'
import { db } from '../db/index.js'
import { parseRoles, type StaffRole } from '../db/platform-tables.js'
import { auth } from './auth.js'
import { clearSignInLock, countedCheck, pinKey } from './sign-in-lock.js'

/**
 * PINs and the lock on a shared computer (ADR 0019; #103). A PIN is a hash like a password's and worth nothing by
 * itself: it says who goes on in a session somebody of the same practice signed in to. Wrong ones are counted per
 * person with the refused sign ins, five in 15 minutes.
 */

/** The roles a person still has after a PIN: theirs without the manager's (ADR 0019). */
export const withoutManager = (roles: readonly StaffRole[]) => roles.filter((role) => role !== 'manager')

/** Set the person's PIN, a first one or another. */
export async function setPin(userId: string, pin: string): Promise<void> {
  const hash = await (await auth().$context).password.hash(pin)
  await db()
    .insert(staffPin)
    .values({ userId, hash })
    .onConflictDoUpdate({ target: staffPin.userId, set: { hash, updatedAt: sql`now()` } })
  await clearSignInLock(pinKey(userId))
}

/** Take the person's PIN away; nobody unlocks a computer as them until they set another. */
export async function removePin(userId: string): Promise<void> {
  await db().delete(staffPin).where(eq(staffPin.userId, userId))
}

/** Whether the person has a PIN. */
export async function hasPin(userId: string): Promise<boolean> {
  const found = await db().select({ userId: staffPin.userId }).from(staffPin).where(eq(staffPin.userId, userId))
  return found.length > 0
}

/** The practice's people who can unlock its computers: a PIN, an open login of their own and a role left without the manager's. */
export async function peopleWithPin(practiceId: string) {
  const people = await db()
    .select({ id: user.id, displayName: user.name, role: member.role })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .innerJoin(staffPin, eq(staffPin.userId, user.id))
    .where(
      and(eq(member.organizationId, practiceId), sql`${user.banned} is not true`, eq(user.temporaryPassword, false)),
    )
  return people
    .map(({ role, ...person }) => ({ ...person, roles: withoutManager(parseRoles(role)) }))
    .filter(({ roles }) => roles.length > 0)
}

/** Whether this is the person's PIN: `locked` once five in 15 minutes were wrong. */
export function checkPin(userId: string, pin: string) {
  return countedCheck({ key: pinKey(userId), userId }, async () => {
    const [kept] = await db().select({ hash: staffPin.hash }).from(staffPin).where(eq(staffPin.userId, userId))
    return !!kept && (await auth().$context).password.verify({ hash: kept.hash, password: pin })
  })
}

/** Lock the computer this session is on; locked already, it stays as it was. */
export async function lockSession(sessionId: string): Promise<void> {
  await db()
    .update(session)
    .set({ lockedAt: sql`coalesce(${session.lockedAt}, now())` })
    .where(eq(session.id, sessionId))
}

/** Open it for the person who gave their PIN: they act from here on, even whose session it is, without the manager role. */
export async function unlockSession(sessionId: string, personId: string): Promise<void> {
  await db().update(session).set({ lockedAt: null, actingUserId: personId }).where(eq(session.id, sessionId))
}

/**
 * Lock every computer the person unlocked with their PIN, theirs or a colleague's session: their login was closed or
 * their password replaced.
 */
export async function lockWherePersonActs(userId: string): Promise<void> {
  await db().update(session).set({ lockedAt: sql`now()` }).where(eq(session.actingUserId, userId))
}
