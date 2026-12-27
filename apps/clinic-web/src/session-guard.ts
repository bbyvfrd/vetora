import type { QueryClient } from '@tanstack/react-query'
import { redirect } from '@tanstack/react-router'
import type { Me } from '@vetora/contracts'
import { Locked, meQuery, SignedOut } from './session'

/** Who is at the computer, for a page that needs somebody: the sign in page without a session, the lock screen while it is locked. */
export async function requireSession(queryClient: QueryClient): Promise<Me> {
  try {
    return await queryClient.ensureQueryData(meQuery)
  } catch (error) {
    if (error instanceof SignedOut) throw redirect({ to: '/sign-in' })
    if (error instanceof Locked) throw redirect({ to: '/locked', search: { heard: true } })
    throw error
  }
}
