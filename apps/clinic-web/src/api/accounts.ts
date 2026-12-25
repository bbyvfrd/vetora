import { queryOptions } from '@tanstack/react-query'
import type { ClientAccount, ClientsFound, Me } from '@vetora/contracts'
import { api } from './client'
import { practiceParams } from './practice'

/**
 * The clients a text finds, or who owe when it is blank, and one client's account (#62). Both are asked again each time
 * they are opened, since any payment or invoice moves them.
 */

export const clientsQuery = (me: Me, text: string) =>
  queryOptions({
    queryKey: ['clients', me.practice.id, text] as const,
    queryFn: async (): Promise<ClientsFound> => {
      const { data, response } = await api.POST('/api/p/{practiceId}/clients/search', {
        params: practiceParams(me),
        body: { text },
      })
      if (!data) throw new Error(`client search answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })

export const clientAccountQuery = (me: Me, clientId: string) =>
  queryOptions({
    queryKey: ['client-account', me.practice.id, clientId] as const,
    queryFn: async (): Promise<ClientAccount> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/clients/{clientId}/account', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, clientId } },
      })
      if (!data) throw new Error(`client account answered ${response.status}`)
      return data
    },
    staleTime: 0,
  })
