import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { ClientsPage } from '../../../pages/ClientsPage'
import { meQuery } from '../../../session'

/** A place the rail does not offer the person sends them home, as an old bookmark of it would. */
export const Route = createFileRoute('/_app/clients/')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'invoiceAndTakePayment')) throw redirect({ to: '/' })
  },
  component: ClientsPage,
})
