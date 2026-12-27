import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  ChangeHeaders,
  LoginAct,
  NewStaffMember,
  PracticeHeaders,
  PracticePath,
  Staff,
  StaffChange,
  StaffPath,
  TemporaryPassword,
  versionOfTag,
} from '@vetora/contracts'
import type { Context } from 'hono'
import { z } from 'zod'
import {
  actOnLogin,
  addColleague,
  changeColleague,
  resetColleaguePassword,
  staffOfPractice,
} from '../modules/identity-access/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'
import { waitForLogins } from './turns.js'

/**
 * The staff and their logins, kept by the manager (spec #100, stories 3 to 6; ADR 0020; #102). A password leaves once, in
 * the answer that made it. What a manager could lock themselves out with, their own role and login, is refused.
 */

/** A new colleague's id is a UUID v7 the client generates, and becomes their login's. */
const NewStaffPath = PracticePath.extend({ staffId: z.uuidv7() })

const keepsStaff = [waitForLogins, practiceRoute('keepStaff')]

const own = 'It is your own login: change it on your profile (problem details, title "Your own login")'
const missing = { 404: { description: 'No staff member of the practice has this id (problem details)' } } as const
const password = {
  description: 'The password they sign in with first, answered once',
  content: { 'application/json': { schema: TemporaryPassword } },
}

export const staffRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/staff',
  summary: 'The staff and their logins',
  description: 'Everybody with a login at the practice, closed ones too.',
  middleware: keepsStaff,
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: { 200: { description: 'The staff', content: { 'application/json': { schema: Staff } } }, ...refusals },
})

export const addStaffRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/staff/{staffId}',
  summary: 'Add a colleague',
  description:
    'Makes a login at the practice and answers with its first password, which its person replaces before anything else.',
  middleware: keepsStaff,
  request: {
    params: NewStaffPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewStaffMember } }, required: true },
  },
  responses: {
    200: password,
    ...refusals,
    409: { description: 'The username is taken at this practice, or the id is (problem details)' },
  },
})

export const changeStaffRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/staff/{staffId}/details',
  summary: "Change a colleague's name and roles",
  middleware: keepsStaff,
  request: {
    params: StaffPath,
    headers: ChangeHeaders,
    body: { content: { 'application/json': { schema: StaffChange } }, required: true },
  },
  responses: {
    204: { description: 'Saved; the roles hold from their next request' },
    ...refusals,
    ...missing,
    409: { description: 'A manager does not take the role from themselves (problem details)' },
    412: { description: 'Somebody changed them since: read them again (problem details)' },
  },
})

export const resetStaffPasswordRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/staff/{staffId}/password',
  summary: "Reset a colleague's password",
  description: 'Makes them a new first password, ends their sessions and removes their PIN.',
  middleware: keepsStaff,
  request: { params: StaffPath, headers: PracticeHeaders },
  responses: { 200: password, ...refusals, ...missing, 409: { description: own } },
})

export const loginActRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/staff/{staffId}/login',
  summary: "Close, open or unlock a colleague's login",
  description:
    'Closes a login, which ends its sessions and signs in nowhere, or opens it again; unlocks one that wrong passwords locked; or takes a lost authenticator app off it.',
  middleware: keepsStaff,
  request: {
    params: StaffPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: LoginAct } }, required: true },
  },
  responses: { 204: { description: 'Done' }, ...refusals, ...missing, 409: { description: own } },
})

/** Why a colleague's login was left as it was. */
const refused = (c: Context, why: 'missing' | 'self' | 'no-manager') =>
  why === 'missing'
    ? problem(c, 404, 'No such staff member')
    : why === 'self'
      ? problem(c, 409, 'Your own login')
      : problem(c, 403, 'Not permitted for these roles')

export const getStaff: RouteHandler<typeof staffRoute, Env> = async (c) => {
  const staff = await staffOfPractice()
  return c.json(
    {
      staff: staff.map(({ username, lockedUntil, ...member }) => ({
        ...member,
        handle: username.split('@')[0] ?? '',
        lockedUntil: lockedUntil?.toISOString() ?? null,
      })),
    },
    200,
  )
}

export const putStaff: RouteHandler<typeof addStaffRoute, Env> = async (c) => {
  const added = await addColleague({ id: c.req.valid('param').staffId, ...c.req.valid('json') })
  if (added.status === 'taken') return problem(c, 409, 'Username taken')
  if (added.status === 'id-taken') return problem(c, 409, 'Already added')
  return c.json({ password: added.password }, 200)
}

export const putStaffDetails: RouteHandler<typeof changeStaffRoute, Env> = async (c) => {
  const outcome = await changeColleague({
    id: c.req.valid('param').staffId,
    ...c.req.valid('json'),
    version: versionOfTag(c.req.valid('header')['if-match']),
  })
  if (outcome === 'stale') return problem(c, 412, 'Changed since')
  if (outcome !== 'saved') return refused(c, outcome)
  return c.body(null, 204)
}

export const postStaffPassword: RouteHandler<typeof resetStaffPasswordRoute, Env> = async (c) => {
  const reset = await resetColleaguePassword(c.req.valid('param').staffId)
  if (reset.status !== 'reset') return refused(c, reset.status)
  return c.json({ password: reset.password }, 200)
}

export const postLoginAct: RouteHandler<typeof loginActRoute, Env> = async (c) => {
  const outcome = await actOnLogin(c.req.valid('param').staffId, c.req.valid('json').act)
  if (outcome !== 'done') return refused(c, outcome)
  return c.body(null, 204)
}
