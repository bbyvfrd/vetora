import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { StockPage } from '../../../pages/StockPage'
import { meQuery } from '../../../session'

export const Route = createFileRoute('/_app/stock/')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'readMedicines')) throw redirect({ to: '/' })
  },
  component: StockPage,
})
