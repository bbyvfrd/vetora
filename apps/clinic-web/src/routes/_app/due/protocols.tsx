import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { ProtocolsPage } from '../../../pages/ProtocolsPage'
import { meQuery } from '../../../session'

export const Route = createFileRoute('/_app/due/protocols')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'keepProtocols')) throw redirect({ to: '/' })
  },
  component: ProtocolsPage,
})
