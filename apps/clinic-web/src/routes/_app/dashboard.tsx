import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { DashboardPage, type Preset, presets } from '../../pages/DashboardPage'
import { meQuery } from '../../session'

/** A place the rail does not offer the person sends them home, as an old bookmark of it would. */
export const Route = createFileRoute('/_app/dashboard')({
  validateSearch: (search: Record<string, unknown>): { period?: Preset; invoices?: true } => {
    const period = presets.find((preset) => preset === search.period)
    return {
      ...(period && period !== 'today' ? { period } : {}),
      ...(search.invoices === true || search.invoices === 'true' ? { invoices: true } : {}),
    }
  },
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'readDashboard')) throw redirect({ to: '/' })
  },
  component: DashboardRoute,
})

function DashboardRoute() {
  const { period = 'today', invoices = false } = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <DashboardPage
      preset={period}
      open={invoices}
      onShow={({ preset, open }) =>
        void navigate({ search: { period: preset, ...(open ? { invoices: true } : {}) }, replace: true })
      }
    />
  )
}
