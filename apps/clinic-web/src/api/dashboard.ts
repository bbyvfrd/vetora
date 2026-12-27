import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import type { Dashboard, Me, Period, RevenueEntries } from '@vetora/contracts'
import { api } from './client'
import { practiceParams } from './practice'

/**
 * The owner's daily view (spec #113), asked again each time it is opened, since any payment moves it. A new period keeps
 * the last one's figures until its own arrive.
 */

const dashboardKey = (me: Me, { from, to }: Period) => ['dashboard', me.practice.id, from, to] as const

export const dashboardQuery = (me: Me, period: Period) =>
  queryOptions({
    queryKey: [...dashboardKey(me, period), 'figures'] as const,
    queryFn: async (): Promise<Dashboard> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/dashboard', {
        params: { ...practiceParams(me), query: period },
      })
      if (!data) throw new Error(`the dashboard answered ${response.status}`)
      return data
    },
    staleTime: 0,
    placeholderData: keepPreviousData,
  })

export const revenueQuery = (me: Me, period: Period) =>
  queryOptions({
    queryKey: [...dashboardKey(me, period), 'revenue'] as const,
    queryFn: async (): Promise<RevenueEntries> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/dashboard/revenue', {
        params: { ...practiceParams(me), query: period },
      })
      if (!data) throw new Error(`the revenue answered ${response.status}`)
      return data
    },
    staleTime: 0,
    placeholderData: keepPreviousData,
  })
