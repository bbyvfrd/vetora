import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import { type FirstThing, LanguageUpdate, Me, type StaffRole } from '@vetora/contracts'
import { asc, desc, eq } from 'drizzle-orm'
import { hasPin } from '../platform/auth/pins.js'
import { practice, user } from '../platform/db/control-schema.js'
import { db } from '../platform/db/index.js'
import { location, practiceSettings } from '../platform/db/platform-tables.js'
import { inPractice } from '../platform/db/practice-transaction.js'
import { problem } from '../platform/problem.js'
import { type ActingSession, actingSession, memberOf, rolesNow } from './acting.js'
import type { Env } from './env.js'

/**
 * Who is signed in (spec #18, "Identity and access"; stories 12 and 27): the web app's first call after sign in, and
 * the route that saves a person's language to their login. vetora's own routes, not Better Auth's: the practice and
 * the roles come from the membership, never from Better Auth's active organization (the spike's finding 12).
 */

export const meRoute = createRoute({
  method: 'get',
  path: '/api/me',
  summary: 'Who is signed in',
  description:
    'The person at the computer, who signed in or who unlocked it with a PIN since, their practice with the roles that count for them now, what they have to do before anything else, and the active locations with the default marked.',
  responses: {
    200: { description: 'The signed in person', content: { 'application/json': { schema: Me } } },
    401: { description: 'No session (problem details)' },
    403: { description: 'The login has no active practice (problem details)' },
    423: { description: 'The computer is locked (problem details)' },
  },
})

export const languageRoute = createRoute({
  method: 'put',
  path: '/api/me/language',
  summary: "Save the person's language",
  description: 'Saves the interface language to the login, so it follows the person to any computer.',
  request: { body: { content: { 'application/json': { schema: LanguageUpdate } }, required: true } },
  responses: {
    204: { description: 'Saved' },
    400: { description: 'Not one of az, ru and en (problem details)' },
    401: { description: 'No session (problem details)' },
    423: { description: 'The computer is locked (problem details)' },
  },
})

/** What comes before every page for whoever signed in themselves (ADR 0019, ADR 0020); nothing after a PIN. */
function firstThing(
  { signedInThemselves, twoFactor }: ActingSession,
  { temporaryPassword, roles }: { temporaryPassword: boolean; roles: readonly StaffRole[] },
): FirstThing | null {
  if (!signedInThemselves) return null
  if (temporaryPassword) return 'choosePassword'
  return roles.includes('manager') && !twoFactor ? 'setUpTwoFactor' : null
}

export const getMe: RouteHandler<typeof meRoute, Env> = async (c) => {
  const session = await actingSession(c)
  if (session instanceof Response) return session
  const person = await memberOf(session.personId)
  const [here] = person
    ? await db()
        .select({
          id: practice.id,
          code: practice.slug,
          status: practice.status,
          schemaName: practice.schemaName,
          roleName: practice.roleName,
        })
        .from(practice)
        .where(eq(practice.id, person.practiceId))
    : []
  // Fail closed: no membership, a practice that is not active, or no role among the five.
  if (!person || person.roles.length === 0 || here?.status !== 'active') return problem(c, 403, 'No active practice')
  const actor = { actorId: session.personId, requestId: c.get('requestId') }
  const { settings, locations } = await inPractice(here, actor, async (tx) => {
    const [row] = await tx
      .select({
        name: practiceSettings.displayName,
        timeZone: practiceSettings.timeZone,
        lockAfterMinutes: practiceSettings.lockAfterMinutes,
      })
      .from(practiceSettings)
    const rows = await tx
      .select({ id: location.id, name: location.name, isDefault: location.isDefault })
      .from(location)
      .where(eq(location.active, true))
      .orderBy(desc(location.isDefault), asc(location.name))
    return { settings: row, locations: rows }
  })
  if (!settings) return problem(c, 403, 'No active practice')
  return c.json(
    {
      id: session.personId,
      displayName: person.name,
      language: person.language,
      practice: { id: here.id, code: here.code, roles: rolesNow(session, person.roles), ...settings },
      mustDo: firstThing(session, person),
      twoFactor: person.twoFactorEnabled,
      hasPin: await hasPin(session.personId),
      signedInThemselves: session.signedInThemselves,
      locations,
    },
    200,
  )
}

export const putLanguage: RouteHandler<typeof languageRoute, Env> = async (c) => {
  const session = await actingSession(c)
  if (session instanceof Response) return session
  const { language } = c.req.valid('json')
  await db().update(user).set({ language, updatedAt: new Date() }).where(eq(user.id, session.personId))
  return c.body(null, 204)
}
