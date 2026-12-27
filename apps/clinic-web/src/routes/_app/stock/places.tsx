import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { StockPlacesPage } from '../../../pages/StockPlacesPage'
import { meQuery } from '../../../session'

export const Route = createFileRoute('/_app/stock/places')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'keepStock')) throw redirect({ to: '/stock' })
  },
  component: StockPlacesPage,
})
