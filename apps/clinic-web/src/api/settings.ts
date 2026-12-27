import { queryOptions } from '@tanstack/react-query'
import type { ClinicSettings, Imports, ListedProducts, ListedServices, Me, Staff } from '@vetora/contracts'
import { api } from './client'
import { practiceParams } from './practice'

/** What the manager keeps under Settings (spec #100), each asked again whenever its tab opens. */

export const settingsKey = (me: Me) => ['settings', me.practice.id] as const

export const staffQuery = (me: Me) =>
  queryOptions({
    queryKey: [...settingsKey(me), 'staff'] as const,
    queryFn: async (): Promise<Staff['staff']> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/staff', { params: practiceParams(me) })
      if (!data) throw new Error(`the staff answered ${response.status}`)
      return data.staff
    },
    staleTime: 0,
  })

/** The clinic's details and its branches (#104); its logo is an image of its own. */
export const clinicQuery = (me: Me) =>
  queryOptions({
    queryKey: [...settingsKey(me), 'clinic'] as const,
    queryFn: async (): Promise<ClinicSettings> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/settings', { params: practiceParams(me) })
      if (!data) throw new Error(`the settings answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })

/** The logo of this hash, in an address an image can show. */
export const logoQuery = (me: Me, hash: string) =>
  queryOptions({
    queryKey: [...settingsKey(me), 'logo', hash] as const,
    queryFn: async (): Promise<string | null> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/settings/logo', { params: practiceParams(me) })
      if (!data) throw new Error(`the logo answered ${response.status}`)
      return data.logo
    },
    staleTime: Number.POSITIVE_INFINITY,
  })

/** Put a logo in place, sent as a form. */
export const sendLogo = (me: Me, file: File) =>
  api.PUT('/api/p/{practiceId}/settings/logo', {
    params: practiceParams(me),
    // The generated type of a file's bytes is a string; the form below is what is sent.
    body: { file: '' },
    bodySerializer: () => {
      const form = new FormData()
      form.set('file', file)
      return form
    },
  })

/** Every service, those taken off the price list too (#105). */
export const listedServicesQuery = (me: Me) =>
  queryOptions({
    queryKey: [...settingsKey(me), 'services'] as const,
    queryFn: async (): Promise<ListedServices> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/price-list/services', {
        params: practiceParams(me),
      })
      if (!data) throw new Error(`the services answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })

/** Every product with its doses, those taken off the price list too (#106). */
export const listedProductsQuery = (me: Me) =>
  queryOptions({
    queryKey: [...settingsKey(me), 'products'] as const,
    queryFn: async (): Promise<ListedProducts> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/price-list/products', {
        params: practiceParams(me),
      })
      if (!data) throw new Error(`the products answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })

/** The clinic's own lists brought in (#109), and whether more may be. */
export const importsQuery = (me: Me) =>
  queryOptions({
    queryKey: [...settingsKey(me), 'imports'] as const,
    queryFn: async (): Promise<Imports> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/imports', { params: practiceParams(me) })
      if (!data) throw new Error(`the imports answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })
