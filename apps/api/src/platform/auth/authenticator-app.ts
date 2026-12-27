import { createOTP } from '@better-auth/utils/otp'
import { generateRandomString, symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto'
import { and, eq, gt, ne, sql } from 'drizzle-orm'
import { session, twoFactor, user, verification } from '../db/control-schema.js'
import { db } from '../db/index.js'
import { uuidv7 } from '../ids.js'
import { auth } from './auth.js'
import type { OwnLogin } from './logins.js'
import { APP_ISSUER, recoveryCodes, setUpKey, setUpOf } from './two-factor.js'

/**
 * Setting up an authenticator app (ADR 0019; #101). Better Auth's plugin takes an app off before another is set up; here
 * a new one waits beside the old until its first code is given, so a set up nobody finished leaves the login as it was.
 * What is kept is what the plugin reads at sign in: the secret and the recovery codes, encrypted as it does.
 */

/** Long enough to install an app on the way. */
const SET_UP_MINUTES = 30
const SECRET_LENGTH = 32

type WaitingApp = Pick<typeof twoFactor.$inferInsert, 'secret' | 'backupCodes'>

/** Start setting an app up, in place of any set up started before: what it needs, told this once. */
export async function startApp({ id, username }: OwnLogin) {
  const { secretConfig: key } = await auth().$context
  const secret = generateRandomString(SECRET_LENGTH)
  const codes = recoveryCodes()
  const app: WaitingApp = {
    secret: await symmetricEncrypt({ key, data: secret }),
    backupCodes: await symmetricEncrypt({ key, data: JSON.stringify(codes) }),
  }
  await db().transaction(async (tx) => {
    await tx.delete(verification).where(setUpOf(id))
    await tx.insert(verification).values({
      id: uuidv7(),
      identifier: setUpKey(id),
      value: JSON.stringify(app),
      expiresAt: sql`now() + make_interval(mins => ${SET_UP_MINUTES})`,
    })
  })
  const uri = createOTP(secret).url(APP_ISSUER, username)
  return { uri, key: new URL(uri).searchParams.get('secret') ?? '', recoveryCodes: codes }
}

/**
 * Turn the app that waits on with the first code it shows: the login's only one from here on, and this session one that
 * was signed in to with a code. Every other session of the person ends. `none` when nothing waits.
 */
export async function confirmApp(userId: string, sessionId: string, code: string): Promise<'on' | 'wrong' | 'none'> {
  const [waiting] = await db()
    .select({ value: verification.value })
    .from(verification)
    .where(and(setUpOf(userId), gt(verification.expiresAt, sql`now()`)))
  if (!waiting) return 'none'
  const app = JSON.parse(waiting.value) as WaitingApp
  const secret = await symmetricDecrypt({ key: (await auth().$context).secretConfig, data: app.secret })
  if (!(await createOTP(secret).verify(code))) return 'wrong'
  return db().transaction(async (tx) => {
    // Gone when another set up was started, or this one confirmed, a moment ago.
    const taken = await tx
      .delete(verification)
      .where(and(setUpOf(userId), eq(verification.value, waiting.value)))
      .returning({ id: verification.id })
    if (taken.length === 0) return 'none'
    const on = { ...app, verified: true, failedVerificationCount: 0, lockedUntil: null }
    await tx
      .insert(twoFactor)
      .values({ id: uuidv7(), userId, ...on })
      .onConflictDoUpdate({ target: twoFactor.userId, set: on })
    await tx.update(user).set({ twoFactorEnabled: true, updatedAt: new Date() }).where(eq(user.id, userId))
    await tx.update(session).set({ twoFactor: true }).where(eq(session.id, sessionId))
    await tx.delete(session).where(and(eq(session.userId, userId), ne(session.id, sessionId)))
    return 'on'
  })
}
