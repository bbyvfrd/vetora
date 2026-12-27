import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@vetora/contracts'
import { and, eq, ne } from 'drizzle-orm'
import { member, session, staffPin, user } from '../db/control-schema.js'
import type { LangCode } from '../db/domains.js'
import { db } from '../db/index.js'
import { joinRoles, type StaffRole } from '../db/platform-tables.js'
import { uuidv7 } from '../ids.js'
import { auth, withPinnedId } from './auth.js'
import { placeholderEmail, usernameOf } from './names.js'
import { lockWherePersonActs, removePin } from './pins.js'
import { clearSignInLock, countedCheck, locksOf, pinKey } from './sign-in-lock.js'
import { readableText } from './two-factor.js'

/**
 * Logins on the server side (spec #18, "Identity and access"): what provisioning and the staff service
 * (src/modules/identity-access) do with Better Auth's server API, which no HTTP route reaches. A login is found by its
 * username, created through the admin plugin's createUser when missing, and has its password replaced with every
 * session ended. A password is asked for only when one is written, and checked here, since createUser checks only its
 * maximum length.
 */

/** What a password lacks for a login, or undefined when it will do: 10 characters at least, 128 at most. */
export function passwordProblem(password: string): 'too-short' | 'too-long' | undefined {
  if (password.length < MIN_PASSWORD_LENGTH) return 'too-short'
  if (password.length > MAX_PASSWORD_LENGTH) return 'too-long'
  return undefined
}

/**
 * The id of the login with this username, or undefined.
 * @public
 */
export async function findLogin(username: string): Promise<string | undefined> {
  const [found] = await db().select({ id: user.id }).from(user).where(eq(user.username, username))
  return found?.id
}

/**
 * The username the login with this id signs in with, at whichever practice, or undefined without one.
 * @public
 */
export async function usernameOfLogin(userId: string): Promise<string | undefined> {
  const [found] = await db().select({ username: user.username }).from(user).where(eq(user.id, userId))
  return found?.username
}

/** @public */
export type LoginInput = {
  handle: string
  practiceCode: string
  /** The person's display name. */
  name: string
  /** Their interface language at first: the practice's default language. */
  language: LangCode
  /** Asked only when the login is created: a hidden prompt, or standard input (src/platform/prompt.ts). */
  password: () => Promise<string>
  /** The id the new login takes, for a practice whose first manager has a staff_member row and no login yet. */
  id?: string
  /** The password is one its person did not choose: they replace it before anything else (ADR 0020). */
  temporary?: boolean
}

/** @public */
export type EnsuredLogin =
  | { status: 'existing'; userId: string }
  | { status: 'created'; userId: string }
  | { status: 'password-rejected'; problem: 'too-short' | 'too-long' }

/**
 * The login for `handle@practice-code`: the one already there (nothing changes), or a new one.
 * @public
 */
export async function ensureLogin(input: LoginInput): Promise<EnsuredLogin> {
  const username = usernameOf(input.handle, input.practiceCode)
  const existing = await findLogin(username)
  if (existing) return { status: 'existing', userId: existing }
  const password = await input.password()
  const problem = passwordProblem(password)
  if (problem) return { status: 'password-rejected', problem }
  const create = () =>
    auth().api.createUser({
      body: {
        email: placeholderEmail(input.handle, input.practiceCode),
        password,
        name: input.name,
        data: {
          username,
          displayUsername: username,
          language: input.language,
          temporaryPassword: input.temporary ?? false,
        },
      },
    })
  const created = await (input.id ? withPinnedId('user', input.id, create) : create())
  return { status: 'created', userId: created.user.id }
}

/** @public */
export type PasswordReset =
  | { status: 'reset'; userId: string; sessionsEnded: number }
  | { status: 'no-login' }
  | { status: 'password-rejected'; problem: 'too-short' | 'too-long' }

/**
 * Replace the login's password and end every session it has open (story 16), through Better Auth's own adapter. Its PIN
 * goes too, and a computer it was used on locks: whoever forgot a password may have shared the other (ADR 0019).
 * @public
 */
export async function resetPassword(
  username: string,
  password: () => Promise<string>,
  { temporary = false }: { temporary?: boolean } = {},
): Promise<PasswordReset> {
  const userId = await findLogin(username)
  if (!userId) return { status: 'no-login' }
  const chosen = await password()
  const problem = passwordProblem(chosen)
  if (problem) return { status: 'password-rejected', problem }
  const { internalAdapter, password: passwords } = await auth().$context
  const hash = await passwords.hash(chosen)
  if (await internalAdapter.findCredentialAccount(userId)) {
    await internalAdapter.updatePassword(userId, hash)
  } else {
    await internalAdapter.createAccount({ userId, providerId: 'credential', accountId: userId, password: hash })
  }
  const sessions = await internalAdapter.listSessions(userId)
  await internalAdapter.deleteUserSessions(userId)
  await db().update(user).set({ temporaryPassword: temporary, updatedAt: new Date() }).where(eq(user.id, userId))
  await removePin(userId)
  await lockWherePersonActs(userId)
  return { status: 'reset', userId, sessionsEnded: sessions.length }
}

/** A login as its own person's session names it. */
export type OwnLogin = { id: string; username: string }

/**
 * Whether this is the person's own password, asked for again before their login changes (#101). Wrong ones count with
 * the refused sign ins of their username, so a computer left open is no way round the lock.
 */
export function checkOwnPassword({ id, username }: OwnLogin, password: string) {
  return countedCheck({ key: username, userId: id }, async () => {
    const { internalAdapter, password: passwords } = await auth().$context
    const hash = (await internalAdapter.findCredentialAccount(id))?.password
    return !!hash && passwords.verify({ hash, password })
  })
}

/** Replace the person's password with one they chose, ending every session of theirs but this one (#101). */
export async function chooseOwnPassword(userId: string, password: string, sessionId: string): Promise<void> {
  const { internalAdapter, password: passwords } = await auth().$context
  await internalAdapter.updatePassword(userId, await passwords.hash(password))
  await db()
    .delete(session)
    .where(and(eq(session.userId, userId), ne(session.id, sessionId)))
  await db().update(user).set({ temporaryPassword: false, updatedAt: new Date() }).where(eq(user.id, userId))
}

/**
 * A password for somebody else, easy to read aloud and type: twelve letters and digits, 59 bits, good until its person
 * chooses their own (ADR 0020).
 * @public
 */
export const newTemporaryPassword = () => readableText(12)

/**
 * Give a login its membership of the practice with these roles, or change the roles it has (ADR 0020): the source of
 * truth, of which `staff_member` is the mirror.
 * @public
 */
export async function setMembership(practiceId: string, userId: string, roles: readonly StaffRole[]): Promise<void> {
  const role = joinRoles(roles)
  await db()
    .insert(member)
    .values({ id: uuidv7(), organizationId: practiceId, userId, role, createdAt: new Date() })
    .onConflictDoUpdate({ target: [member.organizationId, member.userId], set: { role } })
}

/** @public */
export async function renameLogin(userId: string, name: string): Promise<void> {
  await db().update(user).set({ name, updatedAt: new Date() }).where(eq(user.id, userId))
}

/**
 * Close a login or open it again (ADR 0020): closed, it is refused at sign in like a wrong password, its sessions end,
 * and a computer its person unlocked locks.
 * @public
 */
export async function setLoginOpen(userId: string, open: boolean): Promise<void> {
  await db().update(user).set({ banned: !open, updatedAt: new Date() }).where(eq(user.id, userId))
  if (open) return
  await db().delete(session).where(eq(session.userId, userId))
  await lockWherePersonActs(userId)
}

/**
 * Free a login the wrong passwords locked, and its PIN with it.
 * @public
 */
export async function unlockSignIn(username: string, userId: string): Promise<void> {
  await clearSignInLock(username)
  await clearSignInLock(pinKey(userId))
}

/**
 * The logins of a practice as its manager sees them, by id: nothing of a password, a code or a PIN but that it is there.
 * @public
 */
export async function loginsOf(practiceId: string) {
  const rows = await db()
    .select({
      id: user.id,
      username: user.username,
      temporaryPassword: user.temporaryPassword,
      twoFactor: user.twoFactorEnabled,
      pin: staffPin.userId,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .leftJoin(staffPin, eq(staffPin.userId, user.id))
    .where(eq(member.organizationId, practiceId))
  const locks = await locksOf(rows.map(({ username }) => username))
  return new Map(
    rows.map(({ pin, ...login }) => [
      login.id,
      { ...login, hasPin: pin !== null, lockedUntil: locks.get(login.username) ?? null },
    ]),
  )
}
