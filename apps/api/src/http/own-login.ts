import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import { OwnPasswordCheck, PasswordChange, PinChange, TwoFactorConfirm, TwoFactorSetup } from '@vetora/contracts'
import type { Context } from 'hono'
import { confirmApp, startApp } from '../platform/auth/authenticator-app.js'
import { checkOwnPassword, chooseOwnPassword } from '../platform/auth/logins.js'
import { removePin, setPin, withoutManager } from '../platform/auth/pins.js'
import { log } from '../platform/log.js'
import { problem } from '../platform/problem.js'
import { actingSession, memberOf } from './acting.js'
import type { Env } from './env.js'

/**
 * What a person changes about their own login (spec #100; ADR 0019; #101, #103): their password, the authenticator
 * app a manager signs in with, their PIN. Each asks for the password again, whoever's session the computer is on, and
 * a wrong one counts with the refused sign ins of their username.
 */

const answers = {
  401: { description: 'No session (problem details)' },
  403: { description: 'The password is not right (problem details, title "Wrong password")' },
  423: { description: 'The computer is locked (problem details)' },
  429: {
    description: 'Five wrong passwords in 15 minutes: the username is locked (problem details, title "Login locked")',
  },
} as const

const invalid = { 400: { description: 'Validation failed (problem details)' } } as const

export const passwordRoute = createRoute({
  method: 'put',
  path: '/api/me/password',
  summary: 'Change your password',
  description:
    'Replaces the password of the person at the computer with another they chose, and ends every other session of theirs.',
  request: { body: { content: { 'application/json': { schema: PasswordChange } }, required: true } },
  responses: { 204: { description: 'Changed' }, ...invalid, ...answers },
})

export const twoFactorRoute = createRoute({
  method: 'post',
  path: '/api/me/two-factor',
  summary: 'Set up an authenticator app',
  description:
    'Starts setting up an authenticator app, and answers with what the app needs and the recovery codes. It counts, in place of an earlier one, once a code of it is confirmed. Only in a session the person signed in to themselves, with a code when they have an app already.',
  request: { body: { content: { 'application/json': { schema: OwnPasswordCheck } }, required: true } },
  responses: {
    200: {
      description: 'What to set the app up with, answered once',
      content: { 'application/json': { schema: TwoFactorSetup } },
    },
    409: {
      description:
        'The computer was unlocked with a PIN, so sign in to do this; or the password is still one somebody else made (problem details)',
    },
    ...invalid,
    ...answers,
  },
})

export const confirmTwoFactorRoute = createRoute({
  method: 'post',
  path: '/api/me/two-factor/confirm',
  summary: 'Confirm the authenticator app',
  description:
    'Turns the app on with the first code it shows, and an earlier one off. The session becomes one that was signed in to with a code, and every other session of the person ends.',
  request: { body: { content: { 'application/json': { schema: TwoFactorConfirm } }, required: true } },
  responses: {
    204: { description: 'On' },
    400: { description: 'Not the code the app shows now, or no set up was started (problem details)' },
    401: answers[401],
    423: answers[423],
  },
})

export const pinRoute = createRoute({
  method: 'put',
  path: '/api/me/pin',
  summary: 'Set your PIN',
  description: 'Sets the PIN the person unlocks a computer of the practice with, in place of the one they had.',
  request: { body: { content: { 'application/json': { schema: PinChange } }, required: true } },
  responses: {
    204: { description: 'Set' },
    409: {
      description:
        'The person is only a manager, which a PIN never makes anybody; or the password is still one somebody else made (problem details)',
    },
    ...invalid,
    ...answers,
  },
})

export const removePinRoute = createRoute({
  method: 'post',
  path: '/api/me/pin/remove',
  summary: 'Remove your PIN',
  request: { body: { content: { 'application/json': { schema: OwnPasswordCheck } }, required: true } },
  responses: { 204: { description: 'Removed, or there was none' }, ...invalid, ...answers },
})

const ownLog = log.child({ source: 'own-login' })

/** Who acts, once they gave their password, or the refusal. */
async function personWithPassword(c: Context<Env>, password: string) {
  const session = await actingSession(c)
  if (session instanceof Response) return session
  const person = await memberOf(session.personId)
  if (!person) return problem(c, 401, 'Not signed in')
  const checked = await checkOwnPassword({ id: session.personId, username: person.username }, password)
  if (checked === 'locked') return problem(c, 429, 'Login locked')
  if (checked === 'wrong') return problem(c, 403, 'Wrong password')
  return { session, person }
}

export const putPassword: RouteHandler<typeof passwordRoute, Env> = async (c) => {
  const { current, password } = c.req.valid('json')
  const own = await personWithPassword(c, current)
  if (own instanceof Response) return own
  await chooseOwnPassword(own.session.personId, password, own.session.sessionId)
  ownLog.info({ userId: own.session.personId }, 'password changed')
  return c.body(null, 204)
}

/** Only a password of their own opens anything for later: one the manager made may still be on a slip of paper (ADR 0020). */
const temporary = (c: Context<Env>) => problem(c, 409, 'Choose your own password first')

export const postTwoFactor: RouteHandler<typeof twoFactorRoute, Env> = async (c) => {
  const { password } = c.req.valid('json')
  const own = await personWithPassword(c, password)
  if (own instanceof Response) return own
  const { session, person } = own
  // A login with an app has only sessions a code was given to; anything else is one that is ending.
  if (!session.signedInThemselves || (person.twoFactorEnabled && !session.twoFactor)) {
    return problem(c, 409, 'Sign in to set up an authenticator app')
  }
  if (person.temporaryPassword) return temporary(c)
  return c.json(await startApp({ id: session.personId, username: person.username }), 200)
}

export const postConfirmTwoFactor: RouteHandler<typeof confirmTwoFactorRoute, Env> = async (c) => {
  const { code } = c.req.valid('json')
  const session = await actingSession(c)
  if (session instanceof Response) return session
  const confirmed = session.signedInThemselves
    ? await confirmApp(session.personId, session.sessionId, code.replaceAll(' ', ''))
    : 'none'
  if (confirmed === 'none') return problem(c, 400, 'No set up was started')
  if (confirmed === 'wrong') return problem(c, 400, 'Wrong code')
  ownLog.info({ userId: session.personId }, 'authenticator app set up')
  return c.body(null, 204)
}

export const putPin: RouteHandler<typeof pinRoute, Env> = async (c) => {
  const { password, pin } = c.req.valid('json')
  const own = await personWithPassword(c, password)
  if (own instanceof Response) return own
  if (withoutManager(own.person.roles).length === 0) return problem(c, 409, 'A PIN never makes anybody a manager')
  if (own.person.temporaryPassword) return temporary(c)
  await setPin(own.session.personId, pin)
  return c.body(null, 204)
}

export const postRemovePin: RouteHandler<typeof removePinRoute, Env> = async (c) => {
  const own = await personWithPassword(c, c.req.valid('json').password)
  if (own instanceof Response) return own
  await removePin(own.session.personId)
  return c.body(null, 204)
}
