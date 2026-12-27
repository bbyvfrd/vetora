import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { StockProductPage } from '../../../pages/StockProductPage'
import { meQuery } from '../../../session'

export const Route = createFileRoute('/_app/stock/$productId')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'readMedicines')) throw redirect({ to: '/' })
  },
  component: StockProductRoute,
})

function StockProductRoute() {
  const { productId } = Route.useParams()
  return <StockProductPage key={productId} productId={productId} />
}
