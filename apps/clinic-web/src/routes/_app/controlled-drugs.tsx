import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { ControlledDrugsPage } from '../../pages/ControlledDrugsPage'
import { meQuery } from '../../session'

/** A place the rail does not offer the person sends them home, as an old bookmark of it would. */
export const Route = createFileRoute('/_app/controlled-drugs')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'readRegister')) throw redirect({ to: '/' })
  },
  component: ControlledDrugsPage,
})
