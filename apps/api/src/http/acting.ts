import type { StaffRole } from '@vetora/contracts'
import { parseRoles } from '@vetora/contracts'
import { and, eq, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { auth } from '../platform/auth/auth.js'
import { withoutManager } from '../platform/auth/pins.js'
import { member, user } from '../platform/db/control-schema.js'
import { db } from '../platform/db/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'

/**
 * Who acts in a request (IN-1; ADR 0019): the person whose session it is, or who unlocked the computer with a PIN
 * since, and the roles that count for them now. `/api/me` and the practice routes both ask here, so what a person sees
 * and what they may do never differ.
 */

/** A session vetora can use: signed in and not locked. */
export type ActingSession = {
  sessionId: string
  /** Whose session it is: who signed in with a password. */
  ownerId: string
  /** Who acts. */
  personId: string
  /** The person who acts signed in themselves; false after a PIN, the owner's own included. */
  signedInThemselves: boolean
  /** The session was signed in to with a code, by its owner. */
  twoFactor: boolean
}

/** The request's session, locked or not, or undefined without one. */
export async function sessionOf(c: Context<Env>): Promise<(ActingSession & { locked: boolean }) | undefined> {
  const found = await auth().api.getSession({ headers: c.req.raw.headers })
  if (!found) return undefined
  const { id, userId, actingUserId, twoFactor, lockedAt } = found.session
  return {
    sessionId: id,
    ownerId: userId,
    personId: actingUserId ?? userId,
    signedInThemselves: !actingUserId,
    twoFactor: twoFactor === true,
    locked: !!lockedAt,
  }
}

/** The request's session, or the refusal: 401 without one, 423 while the computer is locked. */
export async function actingSession(c: Context<Env>) {
  const session = await sessionOf(c)
  if (!session) return problem(c, 401, 'Not signed in')
  if (session.locked) return problem(c, 423, 'Locked')
  return session
}

/** The person who acts as their login has them, with their membership of the practice given, or of theirs when none is. */
export async function memberOf(personId: string, practiceId?: string) {
  const [found] = await db()
    .select({
      practiceId: member.organizationId,
      role: member.role,
      name: user.name,
      username: user.username,
      language: user.language,
      temporaryPassword: user.temporaryPassword,
      twoFactorEnabled: user.twoFactorEnabled,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.userId, personId),
        practiceId ? eq(member.organizationId, practiceId) : undefined,
        // A closed login has no session left; this holds a request that was already on its way.
        sql`${user.banned} is not true`,
      ),
    )
  if (!found) return undefined
  // A value the membership's check would refuse is dropped by parseRoles, never trusted.
  const { role, ...person } = found
  return { ...person, roles: parseRoles(role) }
}

/**
 * The roles that count for who acts: all they hold, the manager's only in a session they signed in to themselves with
 * a code (ADR 0019).
 */
export function rolesNow(
  { signedInThemselves, twoFactor }: Pick<ActingSession, 'signedInThemselves' | 'twoFactor'>,
  held: readonly StaffRole[],
): StaffRole[] {
  return signedInThemselves && twoFactor ? [...held] : withoutManager(held)
}
