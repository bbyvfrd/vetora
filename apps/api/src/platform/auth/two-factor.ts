import { randomInt } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { session, twoFactor, user, verification } from '../db/control-schema.js'
import { db } from '../db/index.js'

/**
 * The code of an authenticator app (ADR 0019; spec 0001, "Auth details": Two factor), around Better Auth's two factor
 * plugin, which checks the codes of a sign in and locks a login after ten wrong ones: which routes the code was given
 * to, the recovery codes, and taking a lost phone's app off a login, which the plugin only does for the person.
 */

/** What an authenticator app shows over the code. */
export const APP_ISSUER = 'vetora'

/** The plugin's paths a code is given to: the session either makes says so, and is the only one the manager role counts in. */
export const CODE_PATHS = {
  app: '/two-factor/verify-totp',
  recovery: '/two-factor/verify-backup-code',
} as const

/** Whether a session made on this path of Better Auth's was signed in to with a code. */
export const gaveCode = (path: string | undefined): boolean =>
  (Object.values(CODE_PATHS) as (string | undefined)[]).includes(path)

const RECOVERY_CODES = 10
/** What a person reads off paper: no letter or digit that looks like another. */
const READABLE = 'abcdefghjkmnpqrstuvwxyz23456789'

/** `length` characters that are read aloud and typed without mistakes: 5 bits each. */
export const readableText = (length: number): string =>
  Array.from({ length }, () => READABLE[randomInt(READABLE.length)]).join('')

/** Ten recovery codes, `abcde-fgh23`, each good for one sign in. */
export const recoveryCodes = (): string[] =>
  Array.from({ length: RECOVERY_CODES }, () => `${readableText(5)}-${readableText(5)}`)

/** Where a set up that was started waits for its first code (authenticator-app.ts), among Better Auth's verifications. */
export const setUpKey = (userId: string) => `app-set-up:${userId}`
export const setUpOf = (userId: string) => eq(verification.identifier, setUpKey(userId))

/**
 * Take the authenticator app off a login: the next sign in asks for the password alone, and a manager is then asked to
 * set one up. Every session of theirs ends. True when there was an app.
 * @public
 */
export async function removeTwoFactor(userId: string): Promise<boolean> {
  return db().transaction(async (tx) => {
    const removed = await tx.delete(twoFactor).where(eq(twoFactor.userId, userId)).returning({ id: twoFactor.id })
    await tx.delete(verification).where(setUpOf(userId))
    await tx.update(user).set({ twoFactorEnabled: false, updatedAt: new Date() }).where(eq(user.id, userId))
    await tx.delete(session).where(eq(session.userId, userId))
    return removed.length > 0
  })
}
