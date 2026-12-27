import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { SalesPage } from '../../../pages/SalesPage'
import { meQuery } from '../../../session'

export const Route = createFileRoute('/_app/sales/')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'invoiceAndTakePayment')) throw redirect({ to: '/' })
  },
  component: SalesPage,
})
