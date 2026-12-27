import { queryOptions } from '@tanstack/react-query'
import type { Appointment, Appointments, Me, Queue, ScheduleSetup, StartVisit } from '@vetora/contracts'
import { compareText } from '@vetora/ui'
import { api } from './client'
import { practiceParams } from './practice'

/**
 * The Schedule and the Queue (spec #79): what appointments are booked with, the appointments of some days, one opened,
 * and who is waiting. All under one key, which a change of this page or, through live updates, of a colleague's marks
 * stale.
 */

export const scheduleKey = (me: Me) => ['schedule', me.practice.id] as const

/** The vets and the rooms of the person's location, by name, and the appointment types. */
export const scheduleSetupQuery = (me: Me) =>
  queryOptions({
    queryKey: [...scheduleKey(me), 'setup', practiceParams(me).header] as const,
    queryFn: async (): Promise<ScheduleSetup> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/schedule/setup', { params: practiceParams(me) })
      if (!data) throw new Error(`schedule setup answered ${response.status}`)
      return {
        ...data,
        veterinarians: data.veterinarians.toSorted((a, b) => compareText(a.displayName, b.displayName)),
        rooms: data.rooms.toSorted((a, b) => compareText(a.name, b.name)),
      }
    },
  })

/** The appointments of the days from `from` to `to`, both included, `YYYY-MM-DD`. */
export const appointmentsQuery = (me: Me, from: string, to: string) =>
  queryOptions({
    queryKey: [...scheduleKey(me), 'appointments', practiceParams(me).header, from, to] as const,
    queryFn: async (): Promise<Appointments['appointments']> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/appointments', {
        params: { ...practiceParams(me), query: { from, to } },
      })
      if (!data) throw new Error(`appointments answered ${response.status}`)
      return data.appointments
    },
  })

/** One appointment, as its drawer shows it. */
export const appointmentQuery = (me: Me, appointmentId: string) =>
  queryOptions({
    queryKey: [...scheduleKey(me), 'appointment', appointmentId] as const,
    queryFn: async (): Promise<Appointment> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/appointments/{appointmentId}', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, appointmentId } },
      })
      if (!data) throw new Error(`appointment answered ${response.status}`)
      return data
    },
  })

/** Who is waiting at the person's location, in the order they are seen. */
export const queueQuery = (me: Me) =>
  queryOptions({
    queryKey: [...scheduleKey(me), 'queue', practiceParams(me).header] as const,
    queryFn: async (): Promise<Queue['arrivals']> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/arrivals', { params: practiceParams(me) })
      if (!data) throw new Error(`queue answered ${response.status}`)
      return data.arrivals
    },
  })

/** Start a visit of somebody in the Queue, of a house call, or of whoever goes straight in, under the page's id. */
export const startVisit = (me: Me, visitId: string, body: StartVisit) =>
  api.PUT('/api/p/{practiceId}/visits/{visitId}', {
    params: { ...practiceParams(me), path: { practiceId: me.practice.id, visitId } },
    body,
  })
