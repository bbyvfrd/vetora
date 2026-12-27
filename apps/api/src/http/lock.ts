import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import { LockPeople, Unlock } from '@vetora/contracts'
import { eq } from 'drizzle-orm'
import { checkPin, lockSession, peopleWithPin, unlockSession } from '../platform/auth/pins.js'
import { practice } from '../platform/db/control-schema.js'
import { db } from '../platform/db/index.js'
import { practiceSettings } from '../platform/db/platform-tables.js'
import { inPractice } from '../platform/db/practice-transaction.js'
import { log } from '../platform/log.js'
import { problem } from '../platform/problem.js'
import { type ActingSession, memberOf, sessionOf } from './acting.js'
import type { Env } from './env.js'

/**
 * The lock on a shared computer (ADR 0019; spec #100, stories 7 and 8; #103): the page locks it when nobody is there,
 * and each person of the practice opens it as themselves with their PIN. The session underneath stays the one somebody
 * signed in to in the morning and ends when it would have. While it is locked these routes and signing out are the
 * only ones that answer.
 */

const answers = {
  401: { description: 'No session (problem details)' },
} as const

export const lockRoute = createRoute({
  method: 'put',
  path: '/api/lock',
  summary: 'Lock this computer',
  description: 'Every route but these and signing out answers 423 until somebody of the practice gives their PIN.',
  responses: { 204: { description: 'Locked' }, ...answers },
})

export const lockPeopleRoute = createRoute({
  method: 'get',
  path: '/api/lock/people',
  summary: 'Who can open this computer',
  description: 'The people of the practice who have a PIN; somebody whose only role is manager is never one.',
  responses: {
    200: { description: 'The people', content: { 'application/json': { schema: LockPeople } } },
    ...answers,
  },
})

export const unlockRoute = createRoute({
  method: 'post',
  path: '/api/lock/open',
  summary: 'Open this computer with a PIN',
  description:
    'The person goes on as themselves: from here on their name is on what is written, with their roles but the manager role. Five wrong PINs in 15 minutes lock that PIN for 15 minutes.',
  request: { body: { content: { 'application/json': { schema: Unlock } }, required: true } },
  responses: {
    204: { description: 'Open' },
    400: { description: 'Validation failed (problem details)' },
    403: { description: 'Not the PIN of that person (problem details)' },
    429: { description: 'That PIN is locked (problem details)' },
    ...answers,
  },
})

export const putLock: RouteHandler<typeof lockRoute, Env> = async (c) => {
  const session = await sessionOf(c)
  if (!session) return problem(c, 401, 'Not signed in')
  await lockSession(session.sessionId)
  return c.body(null, 204)
}

/** The practice whose computer it is: the one of whose session it is. */
async function practiceHere({ ownerId }: ActingSession) {
  const owner = await memberOf(ownerId)
  const [here] = owner
    ? await db()
        .select({
          id: practice.id,
          schemaName: practice.schemaName,
          roleName: practice.roleName,
          status: practice.status,
        })
        .from(practice)
        .where(eq(practice.id, owner.practiceId))
    : []
  return here?.status === 'active' ? here : undefined
}

export const getLockPeople: RouteHandler<typeof lockPeopleRoute, Env> = async (c) => {
  const session = await sessionOf(c)
  const here = session && (await practiceHere(session))
  if (!session || !here) return problem(c, 401, 'Not signed in')
  const [settings] = await inPractice(here, { actorId: session.ownerId, requestId: c.get('requestId') }, (tx) =>
    tx.select({ name: practiceSettings.displayName }).from(practiceSettings),
  )
  return c.json({ clinic: settings?.name ?? '', people: await peopleWithPin(here.id) }, 200)
}

export const postUnlock: RouteHandler<typeof unlockRoute, Env> = async (c) => {
  const { personId, pin } = c.req.valid('json')
  const session = await sessionOf(c)
  const here = session && (await practiceHere(session))
  if (!session || !here) return problem(c, 401, 'Not signed in')
  const person = (await peopleWithPin(here.id)).find(({ id }) => id === personId)
  if (!person) return problem(c, 403, 'Wrong PIN')
  const checked = await checkPin(person.id, pin)
  if (checked === 'locked') return problem(c, 429, 'PIN locked')
  if (checked === 'wrong') return problem(c, 403, 'Wrong PIN')
  await unlockSession(session.sessionId, person.id)
  log.info({ userId: person.id, ownerId: session.ownerId }, 'computer unlocked')
  return c.body(null, 204)
}
