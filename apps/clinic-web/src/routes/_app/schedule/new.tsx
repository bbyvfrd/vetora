import { createFileRoute, redirect } from '@tanstack/react-router'
import { CalendarDay, can, TimeOfDay } from '@vetora/contracts'
import { z } from 'zod'
import { NewAppointmentPage } from '../../../pages/NewAppointmentPage'
import { meQuery } from '../../../session'

/**
 * Where on the Schedule it was pressed, a day, a time and a vet's id, or the patient whose page it was opened from, by
 * id: nothing personal (spec 0001). A bad one is dropped.
 */
const Search = z.object({
  day: CalendarDay.optional().catch(undefined),
  time: TimeOfDay.optional().catch(undefined),
  vet: z.uuid().optional().catch(undefined),
  patient: z.uuid().optional().catch(undefined),
  /** What on the due list it is booked for (#93). */
  due: z.uuid().optional().catch(undefined),
})

export const Route = createFileRoute('/_app/schedule/new')({
  validateSearch: Search,
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'keepSchedule')) throw redirect({ to: '/' })
  },
  component: NewAppointmentPage,
})
