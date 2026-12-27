import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { DuePage } from '../../../pages/DuePage'
import { meQuery } from '../../../session'

export const Route = createFileRoute('/_app/due/')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'keepDueList')) throw redirect({ to: '/' })
  },
  component: DuePage,
})
