import { queryOptions } from '@tanstack/react-query'
import type { InvoicePayments, Me, SaleProducts, Sales } from '@vetora/contracts'
import { api } from './client'
import { practiceParams } from './practice'

/**
 * Sales over the counter (#76, #77) at the person's location: what can be sold, a day's sales, and one invoice's
 * payments. Asked again each time a page opens, since any sale moves them. A change to a sale marks `salesKey` stale.
 */

export const salesKey = (me: Me) => ['sales', me.practice.id, practiceParams(me).header] as const

export const saleProductsQuery = (me: Me) =>
  queryOptions({
    queryKey: [...salesKey(me), 'products'] as const,
    queryFn: async (): Promise<SaleProducts['products']> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/sales/products', { params: practiceParams(me) })
      if (!data) throw new Error(`the products to sell answered ${response.status}`)
      return data.products
    },
    staleTime: 0,
  })

export const salesQuery = (me: Me, day: string) =>
  queryOptions({
    queryKey: [...salesKey(me), 'day', day] as const,
    queryFn: async (): Promise<Sales> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/sales', {
        params: { ...practiceParams(me), query: { day } },
      })
      if (!data) throw new Error(`the sales answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })

export const invoicePaymentsQuery = (me: Me, invoiceId: string) =>
  queryOptions({
    queryKey: [...salesKey(me), 'payments', invoiceId] as const,
    queryFn: async (): Promise<InvoicePayments['payments']> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/invoices/{invoiceId}/payments', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, invoiceId } },
      })
      if (!data) throw new Error(`the payments answered ${response.status}`)
      return data.payments
    },
    staleTime: 0,
  })
