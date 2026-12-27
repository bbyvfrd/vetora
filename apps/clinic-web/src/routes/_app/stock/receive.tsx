import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { ReceiveStockPage } from '../../../pages/ReceiveStockPage'
import { meQuery } from '../../../session'

export const Route = createFileRoute('/_app/stock/receive')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'keepStock')) throw redirect({ to: '/stock' })
  },
  component: ReceiveStockPage,
})
