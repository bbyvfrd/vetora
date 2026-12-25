import { queryOptions } from '@tanstack/react-query'
import type { ClientDebt, Me } from '@vetora/contracts'
import { api } from './client'
import { practiceParams } from './practice'

/**
 * What a client owes on issued invoices and paid ahead (#61), which the take payment dialog settles; asked again each
 * time the dialog opens, since a payment is refused when it is no longer so.
 */
export const clientDebtQuery = (me: Me, clientId: string) =>
  queryOptions({
    queryKey: ['client-debt', me.practice.id, clientId] as const,
    queryFn: async (): Promise<ClientDebt> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/clients/{clientId}/debt', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, clientId } },
      })
      if (!data) throw new Error(`client debt answered ${response.status}`)
      return data
    },
    staleTime: 0,
    gcTime: 0,
  })
