import { queryOptions } from '@tanstack/react-query'
import type { Me, Protocols } from '@vetora/contracts'
import { api } from './client'
import { practiceParams } from './practice'

/** The clinic's protocols, every species' (#92); every change to one answers them as they then stand. */
export const protocolsQuery = (me: Me) =>
  queryOptions({
    queryKey: ['protocols', me.practice.id] as const,
    queryFn: async (): Promise<Protocols> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/preventive/protocols', {
        params: practiceParams(me),
      })
      if (!data) throw new Error(`protocols answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })
