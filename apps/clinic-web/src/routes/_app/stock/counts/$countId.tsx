import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { StockCountPage } from '../../../../pages/StockCountPage'
import { meQuery } from '../../../../session'

export const Route = createFileRoute('/_app/stock/counts/$countId')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'keepStock')) throw redirect({ to: '/stock' })
  },
  component: StockCountRoute,
})

function StockCountRoute() {
  const { countId } = Route.useParams()
  return <StockCountPage key={countId} countId={countId} />
}
