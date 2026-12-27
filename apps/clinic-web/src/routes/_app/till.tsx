import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { TillPage } from '../../pages/TillPage'
import { meQuery } from '../../session'

/** A place the rail does not offer the person sends them home, as an old bookmark of it would. */
export const Route = createFileRoute('/_app/till')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'closeDay')) throw redirect({ to: '/' })
  },
  component: TillPage,
})
