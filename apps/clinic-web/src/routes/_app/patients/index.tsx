import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { PatientsPage } from '../../../pages/PatientsPage'
import { meQuery } from '../../../session'

export const Route = createFileRoute('/_app/patients/')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'readRecords')) throw redirect({ to: '/' })
  },
  component: PatientsPage,
})
