import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { SalePage } from '../../../pages/SalePage'
import { meQuery } from '../../../session'

export const Route = createFileRoute('/_app/sales/$invoiceId')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'invoiceAndTakePayment')) throw redirect({ to: '/' })
  },
  component: SaleRoute,
})

function SaleRoute() {
  const { invoiceId } = Route.useParams()
  // Another sale starts afresh: who it is to, and what was open on it.
  return <SalePage key={invoiceId} invoiceId={invoiceId} />
}
