import { createFileRoute, redirect } from '@tanstack/react-router'
import { TwoFactorPage } from '../pages/TwoFactorPage'
import { requireSession } from '../session-guard'

/** A manager's authenticator app: the first one before anything else, a new phone's from the profile (#101). */
export const Route = createFileRoute('/two-factor')({
  beforeLoad: async ({ context }) => {
    const me = await requireSession(context.queryClient)
    if (me.mustDo !== 'setUpTwoFactor' && !(me.twoFactor && me.signedInThemselves)) throw redirect({ to: '/profile' })
  },
  component: TwoFactorPage,
})
