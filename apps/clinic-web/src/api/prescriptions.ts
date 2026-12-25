import { queryOptions } from '@tanstack/react-query'
import type { Me, Prescription, Products } from '@vetora/contracts'
import { api } from './client'
import { practiceParams } from './practice'

/**
 * What the visit page's Prescription card reads (#43): the products its medication search offers, and the visit's
 * prescriptions, oldest first. Every change to a prescription answers it as it then stands, which the card puts in
 * place of the one in this query's data.
 */

export const productsQuery = (me: Me) =>
  queryOptions({
    queryKey: ['products', me.practice.id] as const,
    queryFn: async (): Promise<Products['products']> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/products', { params: practiceParams(me) })
      if (!data) throw new Error(`products answered ${response.status}`)
      return data.products
    },
    // The products change when an operator loads them; a visit's few minutes need not ask again.
    staleTime: 5 * 60_000,
  })

export const visitPrescriptionsQuery = (me: Me, visitId: string) =>
  queryOptions({
    queryKey: ['visit-prescriptions', me.practice.id, visitId] as const,
    queryFn: async (): Promise<Prescription[]> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/visits/{visitId}/prescriptions', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, visitId } },
      })
      if (!data) throw new Error(`visit prescriptions answered ${response.status}`)
      return data.prescriptions
    },
  })
