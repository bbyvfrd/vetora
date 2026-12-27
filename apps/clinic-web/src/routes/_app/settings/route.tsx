import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { meQuery } from '../../../session'

/** Settings are the manager's alone (spec #100; ADR 0019). */
export const Route = createFileRoute('/_app/settings')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'keepStaff')) throw redirect({ to: '/' })
  },
})
