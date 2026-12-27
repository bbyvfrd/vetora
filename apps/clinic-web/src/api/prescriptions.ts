import { queryOptions } from '@tanstack/react-query'
import type { Administration, DoseBasis, Me, Prescription, Products, UsableLots } from '@vetora/contracts'
import { api } from './client'
import { practiceParams } from './practice'

/**
 * What the visit page's Prescription card reads (#43): the products its medication search offers, and the visit's
 * prescriptions, oldest first. Every change to a prescription answers it as it then stands, which the card puts in
 * place of the one in this query's data. The dose calculator (#44) reads what it starts from for one drug; a weight
 * recorded on the page marks it stale. The Dispense dialog (#45) and the Given in the room card (#46) read the
 * lots of the product they take, and the card what was given at the visit.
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

/** What the calculator starts from on a visit, for every drug: the key a recorded weight marks stale. */
export const doseBasisKey = (me: Me, visitId: string) => ['dose-basis', me.practice.id, visitId] as const

export const doseBasisQuery = (me: Me, visitId: string, productId: string) =>
  queryOptions({
    queryKey: [...doseBasisKey(me, visitId), productId] as const,
    queryFn: async (): Promise<DoseBasis> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/visits/{visitId}/dose-basis', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, visitId }, query: { productId } },
      })
      if (!data) throw new Error(`dose basis answered ${response.status}`)
      return data
    },
  })

/** The lots a product can be taken from at this location, earliest expiry first; asked again each time. */
export const usableLotsQuery = (me: Me, productId: string) =>
  queryOptions({
    queryKey: ['usable-lots', me.practice.id, practiceParams(me).header, productId] as const,
    queryFn: async (): Promise<UsableLots['lots']> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/products/{productId}/lots', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, productId } },
      })
      if (!data) throw new Error(`usable lots answered ${response.status}`)
      return data.lots
    },
    staleTime: 0,
  })

/** What was given at every visit: the key a record taken off marks stale (#92). */
export const administrationsKey = (me: Me) => ['administrations', me.practice.id] as const

/** What was given at a visit (#46), first to last. */
export const administrationsQuery = (me: Me, visitId: string) =>
  queryOptions({
    queryKey: [...administrationsKey(me), visitId] as const,
    queryFn: async (): Promise<Administration[]> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/visits/{visitId}/administrations', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, visitId } },
      })
      if (!data) throw new Error(`administrations answered ${response.status}`)
      return data.administrations
    },
  })
