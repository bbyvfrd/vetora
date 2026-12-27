import { type Action, can, LOCATION_HEADER } from '@vetora/contracts'
import { and, eq } from 'drizzle-orm'
import type { Context, MiddlewareHandler } from 'hono'
import { ruleOf } from '../platform/db/errors.js'
import { location } from '../platform/db/platform-tables.js'
import { inPractice } from '../platform/db/practice-transaction.js'
import { log as baseLog } from '../platform/log.js'
import { isBehind, registeredPractice } from '../platform/practice-registry.js'
import { problem, ruleProblem } from '../platform/problem.js'
import { withPracticeContext } from '../platform/request-context.js'
import { actingSession, memberOf, rolesNow } from './acting.js'
import type { Env } from './env.js'

/**
 * The request context of every route under /api/p/:practiceId (spec #18, "The request context"; spec 0001, "Tenancy
 * and data topology"), the route's own middleware, so each route declares the action it performs where it is
 * declared. In order, each answering before anything of the practice is read: the session (401) and that the computer is
 * not locked (423), who acts in it with their membership and its roles from control.member (403; acting.ts), the registry row through its cache (403 when the practice is not active, 503
 * when its schema is behind this code), the location header (400 when missing), the route's action, fixed or read from
 * the request, against the permission matrix (403). Then one transaction in the practice as the actor: the location is
 * checked against the practice's active locations first (400), and the request's validation and handler run inside it
 * with `{practice, location, actor, db, log}` in the request context. An answer of 400 or more rolls the transaction
 * back; a rule the database refuses at a statement or at COMMIT answers 409 naming its `vetora.*` code (ruleProblem()).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** What every practice route may answer before its handler runs, for its OpenAPI declaration's `responses`. */
export const refusals = {
  400: { description: 'Validation failed, or no location header or one not of this practice (problem details)' },
  401: { description: 'No session (problem details)' },
  403: {
    description:
      'Not a member, a practice not active, a password somebody else made still in use, or an action the roles may not perform (problem details)',
  },
  423: { description: 'The computer is locked (problem details)' },
  503: { description: 'The practice is being updated (problem details)' },
} as const

/** Thrown inside the transaction to roll it back once the handler has answered with a refusal or an error. */
class RollBack extends Error {}

/** Thrown inside the transaction when the location header names no active location of the practice: a 400. */
class ForeignLocation extends Error {}

/**
 * The action a route whose body decides it performs (#23: a weight reading or another vital sign), read from the
 * request once the person is known to be a member; the middleware checks it as it checks a fixed one.
 */
export type ActionOf = (c: Context<Env>) => Promise<Action>

/**
 * Whether the person signed in may perform `action` in the practice the path names: the practice and who acts, or the
 * refusal. A practice route's middleware asks it before its transaction; the live updates (#81), which have none, ask it
 * alone, without the location.
 */
export async function admit(
  c: Context<Env>,
  action: Action | ActionOf,
  beforeAction: () => Response | undefined = () => undefined,
) {
  const session = await actingSession(c)
  if (session instanceof Response) return session
  const practiceId = c.req.param('practiceId') ?? ''
  const person = UUID.test(practiceId) ? await memberOf(session.personId, practiceId) : undefined
  if (!person || person.roles.length === 0) return problem(c, 403, 'Not a member of this practice')
  const registered = await registeredPractice(practiceId)
  if (registered?.status !== 'active') return problem(c, 403, 'No active practice')
  if (isBehind(registered)) return problem(c, 503, 'The practice is being updated')
  const refused = beforeAction()
  if (refused) return refused
  // A password somebody else made is changed before anything is read or written with it (ADR 0020).
  if (person.temporaryPassword) return problem(c, 403, 'Choose your own password first')
  const actor = { id: session.personId, roles: rolesNow(session, person.roles) }
  if (!can(actor.roles, typeof action === 'string' ? action : await action(c))) {
    return problem(c, 403, 'Not permitted for these roles')
  }
  return { registered, actor }
}

/** The refusal of a request that names no location, or undefined (IN-5). */
export const locationRefused = (c: Context<Env>) =>
  UUID.test(c.req.header(LOCATION_HEADER) ?? '') ? undefined : problem(c, 400, 'A location is required')

/** The request context of a practice route that performs `action` (spec #18, "Contracts": the permission matrix). */
export function practiceRoute(action: Action | ActionOf): MiddlewareHandler<Env> {
  return async (c, next) => {
    const locationId = c.req.header(LOCATION_HEADER) ?? ''
    const admitted = await admit(c, action, () => locationRefused(c))
    if (admitted instanceof Response) return admitted
    const { registered, actor } = admitted

    const requestId = c.get('requestId')
    try {
      await inPractice(registered, { actorId: actor.id, requestId }, async (tx) => {
        const [here] = await tx
          .select({ id: location.id })
          .from(location)
          .where(and(eq(location.id, locationId), eq(location.active, true)))
        if (!here) throw new ForeignLocation()
        const context = {
          practice: { id: registered.id, slug: registered.slug },
          location: { id: here.id },
          actor,
          db: tx,
          log: baseLog.child({ requestId, practiceId: registered.id }),
        }
        await withPracticeContext(context, () => next())
        if (c.error || c.res.status >= 400) throw new RollBack()
      })
    } catch (error) {
      if (error instanceof ForeignLocation) return problem(c, 400, 'Not an active location of this practice')
      if (error instanceof RollBack) return
      // A deferred check fails at COMMIT, after the handler answered: its answer becomes the refusal.
      const rule = ruleOf(error)
      if (!rule) throw error
      c.res = ruleProblem(c, rule)
    }
  }
}
