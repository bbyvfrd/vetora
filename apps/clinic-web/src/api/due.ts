import { queryOptions } from '@tanstack/react-query'
import type { DueList, Me, VisitRecheck } from '@vetora/contracts'
import { api } from './client'
import { practiceParams } from './practice'
import { scheduleKey } from './schedule'
import { visitParams } from './visits'

/**
 * What is due, and the recheck a visit asks for (#93). Under the Schedule's key, whose appointments say how an item
 * stands, so live updates of the one refresh the other.
 */
export const dueKey = (me: Me) => [...scheduleKey(me), 'due'] as const

/** What is due from one day to another, both included, `YYYY-MM-DD`, the first due first. */
export const dueQuery = (me: Me, from: string, until: string) =>
  queryOptions({
    queryKey: [...dueKey(me), 'list', from, until] as const,
    queryFn: async (): Promise<DueList['items']> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/due', {
        params: { ...practiceParams(me), query: { from, until } },
      })
      if (!data) throw new Error(`due list answered ${response.status}`)
      return data.items
    },
    staleTime: 0,
  })

export const recheckQuery = (me: Me, visitId: string) =>
  queryOptions({
    queryKey: [...dueKey(me), 'recheck', visitId] as const,
    queryFn: async (): Promise<VisitRecheck> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/visits/{visitId}/recheck', {
        params: visitParams(me, visitId),
      })
      if (!data) throw new Error(`recheck answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })
