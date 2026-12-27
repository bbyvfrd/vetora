import { type QueryClient, queryOptions } from '@tanstack/react-query'
import {
  type ClientRecord,
  type Me,
  type PatientPreventive,
  type PatientRecord,
  type PatientsFound,
  versionTag,
} from '@vetora/contracts'
import { api } from './client'
import { practiceParams } from './practice'
import { scheduleKey } from './schedule'

/**
 * The patients a text finds, one patient's page, and a client as they are registered (spec #83). Each is asked again
 * when it is opened, since a colleague may have changed it.
 */

const patientsKey = (me: Me) => ['patients', me.practice.id] as const

export const patientsQuery = (me: Me, text: string) =>
  queryOptions({
    queryKey: [...patientsKey(me), 'found', text] as const,
    queryFn: async (): Promise<PatientsFound> => {
      const { data, response } = await api.POST('/api/p/{practiceId}/patients/search', {
        params: practiceParams(me),
        body: { text },
      })
      if (!data) throw new Error(`patient search answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })

export const patientQuery = (me: Me, patientId: string) =>
  queryOptions({
    queryKey: [...patientsKey(me), 'patient', patientId] as const,
    queryFn: async (): Promise<PatientRecord> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/patients/{patientId}', {
        params: patientParams(me, patientId),
      })
      if (!data) throw new Error(`patient answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })

/** What a patient was given on a schedule, what is due, and the protocols of its species (#91). */
export const preventiveQuery = (me: Me, patientId: string) =>
  queryOptions({
    queryKey: [...patientsKey(me), 'preventive', patientId] as const,
    queryFn: async (): Promise<PatientPreventive> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/patients/{patientId}/preventive', {
        params: patientParams(me, patientId),
      })
      if (!data) throw new Error(`preventive care answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })

export const clientQuery = (me: Me, clientId: string) =>
  queryOptions({
    queryKey: [...patientsKey(me), 'client', clientId] as const,
    queryFn: async (): Promise<ClientRecord> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/clients/{clientId}', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, clientId } },
      })
      if (!data) throw new Error(`client answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })

/** The path and headers of a request about one patient. */
export const patientParams = (me: Me, patientId: string) => ({
  ...practiceParams(me),
  path: { practiceId: me.practice.id, patientId },
})

/** The headers of a change made against the version that was read. */
export const against = (me: Me, version: number) => ({ ...practiceParams(me).header, 'if-match': versionTag(version) })

/** Ask again for everything that shows a patient or a client: their pages, the visits, the Schedule and the Queue. */
export const refreshPatients = (queryClient: QueryClient, me: Me) =>
  Promise.all(
    [patientsKey(me), ['visit', me.practice.id], ['client-account', me.practice.id], scheduleKey(me)].map((queryKey) =>
      queryClient.invalidateQueries({ queryKey }),
    ),
  )
