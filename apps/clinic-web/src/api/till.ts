import { queryOptions } from '@tanstack/react-query'
import type { Me, Till } from '@vetora/contracts'
import { api } from './client'
import { practiceParams } from './practice'

/** A day of the till at the person's location (#64), asked again each time it is opened: any payment moves it. */
export const tillQuery = (me: Me, day: string) =>
  queryOptions({
    queryKey: ['till', me.practice.id, practiceParams(me).header, day] as const,
    queryFn: async (): Promise<Till> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/till', {
        params: { ...practiceParams(me), query: { day } },
      })
      if (!data) throw new Error(`the till answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })
