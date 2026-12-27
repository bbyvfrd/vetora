import { queryOptions } from '@tanstack/react-query'
import type { Me, ProductStock, Stock, StockCount, StockPlaces } from '@vetora/contracts'
import { api } from './client'
import { practiceParams } from './practice'

/**
 * The stock of the person's location (#69): the list, one product's batches and movements, and the places it is kept
 * in. Asked again each time a page opens, since any dispense moves it. A change to stock marks `stockKey` stale.
 */

export const stockKey = (me: Me) => ['stock', me.practice.id, practiceParams(me).header] as const

export const stockQuery = (me: Me) =>
  queryOptions({
    queryKey: [...stockKey(me), 'list'] as const,
    queryFn: async (): Promise<Stock> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/stock', { params: practiceParams(me) })
      if (!data) throw new Error(`the stock answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })

export const productStockQuery = (me: Me, productId: string) =>
  queryOptions({
    queryKey: [...stockKey(me), 'product', productId] as const,
    queryFn: async (): Promise<ProductStock> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/stock/products/{productId}', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, productId } },
      })
      if (!data) throw new Error(`the product's stock answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })

export const stockPlacesQuery = (me: Me) =>
  queryOptions({
    queryKey: [...stockKey(me), 'places'] as const,
    queryFn: async (): Promise<StockPlaces['places']> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/stock/places', { params: practiceParams(me) })
      if (!data) throw new Error(`the places answered ${response.status}`)
      return data.places
    },
    staleTime: 0,
  })

/** One count of a place (#72). */
export const stockCountQuery = (me: Me, countId: string) =>
  queryOptions({
    queryKey: [...stockKey(me), 'count', countId] as const,
    queryFn: async (): Promise<StockCount> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/stock/counts/{countId}', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, countId } },
      })
      if (!data) throw new Error(`the count answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })

/** What a count's numbers on their way are found by. */
export const countedKey = (countId: string) => ['counted', countId] as const
