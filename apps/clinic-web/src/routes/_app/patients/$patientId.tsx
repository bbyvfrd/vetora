import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { PatientPage } from '../../../pages/PatientPage'
import { meQuery } from '../../../session'

export const Route = createFileRoute('/_app/patients/$patientId')({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'readRecords')) throw redirect({ to: '/' })
  },
  component: PatientRoute,
})

function PatientRoute() {
  const { patientId } = Route.useParams()
  return <PatientPage key={patientId} patientId={patientId} />
}
