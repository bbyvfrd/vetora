import { queryOptions } from '@tanstack/react-query'
import type { Me } from '@vetora/contracts'
import { api } from './api/client'
import { titleOf } from './api/refusals'
import { forgetDraftsOf } from './drafts'
import { noteActivity, tellTabs } from './idle-lock'

/**
 * Who is signed in, and signing in and out (spec #18, "Web app"): `/api/me` is the app's first call after sign in and
 * the shell's guard, and the clinic code is remembered on the computer after a successful sign in, so at a shared desk
 * each person types only their username and password (story 2). The session itself is Better Auth's httpOnly cookie,
 * which the page never sees.
 */

/** `/api/me` said there is no session: never signed in on this computer, signed out, or ended after 12 hours. */
export class SignedOut extends Error {
  constructor() {
    super('not signed in')
    this.name = 'SignedOut'
  }
}

/** `/api/me` said that the computer is locked: somebody with a PIN opens it (#103). */
export class Locked extends Error {
  constructor() {
    super('locked')
    this.name = 'Locked'
  }
}

/** `/api/me` could not be read: no connection, or an API that does not answer. The API's own trouble is reported there. */
export class Unanswered extends Error {
  constructor(options?: ErrorOptions) {
    super('/api/me was not answered', options)
    this.name = 'Unanswered'
  }
}

export const meQuery = queryOptions({
  queryKey: ['me'] as const,
  queryFn: async (): Promise<Me> => {
    const { data, response } = await api.GET('/api/me').catch((cause: unknown) => {
      throw new Unanswered({ cause })
    })
    if (response.status === 401) throw new SignedOut()
    if (response.status === 423) throw new Locked()
    if (!data) throw new Unanswered()
    return data
  },
  // Asked again when the window regains focus after this long, which also finds a session that has ended.
  staleTime: 5 * 60_000,
  retry: false,
})

const clinicCodeKey = 'vetora.clinicCode'

/** The clinic code this computer last signed in with, or ''. */
export function rememberedClinicCode(): string {
  try {
    return localStorage.getItem(clinicCodeKey) ?? ''
  } catch {
    return ''
  }
}

function rememberClinicCode(code: string): void {
  try {
    localStorage.setItem(clinicCodeKey, code)
  } catch {
    // storage may be unavailable (private mode); the code is then typed again next time
  }
}

/**
 * How a sign in ended: in, refused (one answer whichever part was wrong, story 4), locked (five failures within 15
 * minutes lock the username, story 5; the API's 429), or no connection; or not ended yet, a manager's code coming next
 * (ADR 0019).
 */
export type SignInResult = 'signed-in' | 'code' | 'refused' | 'locked' | 'offline'

/** The form a login's two names take on the wire: lower case, without stray spaces, joined as `handle@code`. */
const normalised = (value: string) => value.trim().toLowerCase()

/** Sign in with the three fields of the sign in page; the clinic code is remembered when it works. */
export async function signIn(clinicCode: string, username: string, password: string): Promise<SignInResult> {
  const code = normalised(clinicCode)
  try {
    const { response } = await api.POST('/api/auth/sign-in/username', {
      body: { username: `${normalised(username)}@${code}`, password },
    })
    if (response.status === 429) return 'locked'
    if (response.status === 202) {
      rememberClinicCode(code)
      return 'code'
    }
    if (response.status !== 204) return 'refused'
  } catch {
    return 'offline'
  }
  rememberClinicCode(code)
  noteActivity()
  return 'signed-in'
}

/** How a manager's code ended: in, wrong, too late or too often wrong for this sign in, locked, or no connection. */
export type CodeResult = 'signed-in' | 'wrong' | 'over' | 'locked' | 'offline'

/** The second step of a manager's sign in: a code of the authenticator app, or a recovery code. */
export async function giveCode(code: string): Promise<CodeResult> {
  try {
    const { error, response } = await api.POST('/api/auth/sign-in/code', { body: { code } })
    if (response.status === 429) return 'locked'
    if (response.status !== 204) return titleOf(error) === 'Sign in again' ? 'over' : 'wrong'
  } catch {
    return 'offline'
  }
  noteActivity()
  return 'signed-in'
}

/** End the session. The drafts stay for the same person's next sign in at this computer: they are kept by person. */
export async function endSession(): Promise<void> {
  try {
    await api.POST('/api/auth/sign-out')
  } catch {
    // no connection: the cookie stays until it ends, and the sign in page is shown all the same
  }
}

/**
 * End the session; the page goes to the sign in page whatever the answer, since the session is no use either way.
 * Every draft note this person kept on this computer goes with it (#24): the next person at the desk never sees them.
 * A session that ends on its own keeps them, for the same person's next sign in. The other tabs leave their pages too.
 */
export async function signOut(personId: string): Promise<void> {
  await forgetDraftsOf(personId)
  await endSession()
  tellTabs('signedOut')
}
