import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { ScheduleSetupPage } from '../../../pages/ScheduleSetupPage'
import { meQuery } from '../../../session'

export const Route = createFileRoute('/_app/schedule/setup')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'setUpSchedule')) throw redirect({ to: '/schedule' })
  },
  component: ScheduleSetupPage,
})
