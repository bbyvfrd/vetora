import { queryOptions } from '@tanstack/react-query'
import type { ControlledDrugs, DrugRegister, Me, RegisterPeriod } from '@vetora/contracts'
import { api } from './client'
import { practiceParams } from './practice'

/**
 * The controlled drug register (#56): the practice's controlled drugs, and one's entries for a period, both at the
 * person's location. Read afresh each time the page is opened, since any visit may have added to it.
 */

export const controlledDrugsQuery = (me: Me) =>
  queryOptions({
    queryKey: ['controlled-drugs', me.practice.id, practiceParams(me).header] as const,
    queryFn: async (): Promise<ControlledDrugs['drugs']> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/controlled-drugs', { params: practiceParams(me) })
      if (!data) throw new Error(`controlled drugs answered ${response.status}`)
      return data.drugs
    },
  })

export const drugRegisterQuery = (me: Me, productId: string, period: RegisterPeriod) =>
  queryOptions({
    queryKey: ['drug-register', me.practice.id, practiceParams(me).header, productId, period] as const,
    queryFn: async (): Promise<DrugRegister> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/controlled-drugs/{productId}/entries', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, productId }, query: period },
      })
      if (!data) throw new Error(`the drug register answered ${response.status}`)
      return data
    },
  })
