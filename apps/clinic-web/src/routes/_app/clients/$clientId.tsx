import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { ClientPage } from '../../../pages/ClientPage'
import { meQuery } from '../../../session'

export const Route = createFileRoute('/_app/clients/$clientId')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'invoiceAndTakePayment')) throw redirect({ to: '/' })
  },
  component: ClientRoute,
})

function ClientRoute() {
  const { clientId } = Route.useParams()
  return <ClientPage key={clientId} clientId={clientId} />
}
