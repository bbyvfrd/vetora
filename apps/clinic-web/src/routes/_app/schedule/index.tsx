import { createFileRoute, redirect } from '@tanstack/react-router'
import { CalendarDay, can } from '@vetora/contracts'
import { z } from 'zod'
import { SchedulePage } from '../../../pages/SchedulePage'
import { meQuery } from '../../../session'

/** What the Schedule shows: a day, or the week it is in of one vet; ids and dates, nothing personal (spec 0001). */
const Search = z.object({
  day: CalendarDay.optional().catch(undefined),
  view: z.literal('week').optional().catch(undefined),
  vet: z.uuid().optional().catch(undefined),
})

export const Route = createFileRoute('/_app/schedule/')({
  validateSearch: Search,
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery)
    if (!can(me.practice.roles, 'keepSchedule')) throw redirect({ to: '/' })
  },
  component: SchedulePage,
})
