import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import {
  ensureLogin,
  findLogin,
  loginsOf,
  newTemporaryPassword,
  renameLogin,
  resetPassword,
  setLoginOpen,
  setMembership,
  unlockSignIn,
  usernameOfLogin,
} from '../../platform/auth/logins.js'
import { usernameOf } from '../../platform/auth/names.js'
import { removeTwoFactor } from '../../platform/auth/two-factor.js'
import { joinRoles, practiceSettings, type StaffRole, staffMember } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'

/**
 * The staff as their manager keeps them (spec #100; ADR 0020; #102). The practice's own row is written in the request's
 * transaction, which names the manager in the audit log (IN-1), and the login and membership beside it on a connection
 * of their own, before that transaction commits: should the commit fail, saving again brings the row level with them.
 */

/** Everybody with a row, whether or not their login is still open. */
export async function staffOfPractice() {
  const { db, practice } = practiceContext()
  const [rows, logins] = await Promise.all([
    db
      .select({
        id: staffMember.id,
        displayName: staffMember.displayName,
        roles: staffMember.roles,
        active: staffMember.active,
        version: staffMember.version,
      })
      .from(staffMember),
    loginsOf(practice.id),
  ])
  return rows.flatMap((row) => {
    const login = logins.get(row.id)
    // A row without its login is a half made one, which adding again completes.
    return login ? [{ ...row, ...login }] : []
  })
}

type NewStaff = { id: string; handle: string; displayName: string; roles: StaffRole[] }

/**
 * Add a colleague with a login and a password only the manager sees, once. The same request again, whose answer was
 * lost, makes another password while nobody has replaced the first.
 */
export async function addColleague({ id, handle, displayName, roles }: NewStaff) {
  const { db, practice } = practiceContext()
  const username = usernameOf(handle, practice.slug)
  const added = await db
    .insert(staffMember)
    .values({ id, displayName, roles, active: true, syncedAt: sql`now()` })
    .onConflictDoNothing()
    .returning({ id: staffMember.id })
  if (added.length === 0) {
    const [there] = await db.select().from(staffMember).where(eq(staffMember.id, id))
    if (there?.displayName !== displayName || joinRoles(there.roles) !== joinRoles(roles)) {
      return { status: 'id-taken' as const }
    }
  }
  // Read after the row, which the same request sent twice at once waits for.
  const holder = await findLogin(username)
  if (holder && holder !== id) return { status: 'taken' as const }
  // The id may be a login's already: this practice's under another username, or a stranger's.
  if (!holder && (await usernameOfLogin(id))) return { status: 'id-taken' as const }
  const password = newTemporaryPassword()
  if (holder) {
    const known = (await loginsOf(practice.id)).get(id)
    if (known && !known.temporaryPassword) return { status: 'taken' as const }
    await resetPassword(username, async () => password, { temporary: true })
    await renameLogin(id, displayName)
  } else {
    const [settings] = await db.select({ language: practiceSettings.defaultLanguage }).from(practiceSettings)
    await ensureLogin({
      id,
      handle,
      practiceCode: practice.slug,
      name: displayName,
      language: settings?.language ?? 'az',
      password: async () => password,
      temporary: true,
    })
  }
  await setMembership(practice.id, id, roles)
  return { status: 'added' as const, password }
}

/**
 * The colleague's row, locked for a change together with the manager's own: of two managers who take the role from
 * each other at once, the second is one no longer. Undefined when there is no such colleague.
 */
async function lockedStaff(id: string) {
  const { db, actor } = practiceContext()
  const rows = await db
    .select()
    .from(staffMember)
    .where(inArray(staffMember.id, [id, actor.id]))
    .orderBy(staffMember.id)
    .for('update')
  const own = rows.find((row) => row.id === actor.id)
  if (!own?.active || !own.roles.includes('manager')) return 'no-manager' as const
  return rows.find((row) => row.id === id) ?? ('missing' as const)
}

/** Change what a colleague is called and may do, from their next request on. */
export async function changeColleague(change: {
  id: string
  displayName: string
  roles: StaffRole[]
  version: number
}) {
  const { db, practice, actor } = practiceContext()
  const row = await lockedStaff(change.id)
  if (typeof row === 'string') return row
  if (row.version !== change.version) return 'stale' as const
  // So a practice is never left without a manager (docs/adr/0020): only another one takes the role away.
  if (change.id === actor.id && !change.roles.includes('manager')) return 'self' as const
  const { displayName, roles } = change
  await db.update(staffMember).set({ displayName, roles, syncedAt: sql`now()` }).where(eq(staffMember.id, change.id))
  await renameLogin(change.id, displayName)
  await setMembership(practice.id, change.id, roles)
  return 'saved' as const
}

/** A colleague's login, never one's own: what a person does to theirs is on their profile. */
async function colleagueLogin(id: string) {
  const { practice, actor } = practiceContext()
  if (id === actor.id) return 'self' as const
  const row = await lockedStaff(id)
  if (typeof row === 'string') return row
  return (await loginsOf(practice.id)).get(id) ?? ('missing' as const)
}

/** Give a colleague who forgot theirs another password, which they replace when they sign in. */
export async function resetColleaguePassword(id: string) {
  const { log } = practiceContext()
  const login = await colleagueLogin(id)
  if (typeof login === 'string') return { status: login }
  const password = newTemporaryPassword()
  await resetPassword(login.username, async () => password, { temporary: true })
  log.info({ staffId: id }, 'password reset by a manager')
  return { status: 'reset' as const, password }
}

/** Close a colleague's login or open it again, free it from the sign in lock, or take a lost phone off it. */
export async function actOnLogin(id: string, act: 'close' | 'open' | 'unlock' | 'removeApp') {
  const { db, log } = practiceContext()
  const login = await colleagueLogin(id)
  if (typeof login === 'string') return login
  if (act === 'unlock') await unlockSignIn(login.username, id)
  else if (act === 'removeApp') await removeTwoFactor(id)
  else {
    const active = act === 'open'
    await db
      .update(staffMember)
      .set({ active, syncedAt: sql`now()` })
      .where(and(eq(staffMember.id, id), ne(staffMember.active, active)))
    await setLoginOpen(id, active)
  }
  log.info({ staffId: id, act }, 'login changed by a manager')
  return 'done' as const
}
