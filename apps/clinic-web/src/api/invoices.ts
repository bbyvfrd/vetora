import { queryOptions } from '@tanstack/react-query'
import type { Invoice, Me, Services } from '@vetora/contracts'
import { api } from './client'
import { practiceParams } from './practice'

/**
 * What an invoice card reads (#25, #76): the price list its search offers, and the visit's or the sale's invoice, null
 * before its first line. Every change to the invoice answers the invoice as it then stands, which the card puts in
 * place of this query's data.
 */

export const servicesQuery = (me: Me) =>
  queryOptions({
    queryKey: ['services', me.practice.id] as const,
    queryFn: async (): Promise<Services['services']> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/services', { params: practiceParams(me) })
      if (!data) throw new Error(`services answered ${response.status}`)
      return data.services
    },
    // The price list changes when an operator loads it; a visit's few minutes need not ask again.
    staleTime: 5 * 60_000,
  })

/** An invoice by its id: a void one, which no visit's card shows (#63). */
export const invoiceQuery = (me: Me, invoiceId: string) =>
  queryOptions({
    queryKey: ['invoice', me.practice.id, invoiceId] as const,
    queryFn: async (): Promise<Invoice> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/invoices/{invoiceId}', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, invoiceId } },
      })
      if (!data) throw new Error(`invoice answered ${response.status}`)
      return data
    },
  })

/**
 * The invoice a page works on, null before its first line: a visit's, by its visit, whatever corrects it, or a sale's
 * (#76), by its own id.
 */
export const shownInvoiceQuery = (me: Me, { id, visitId }: Pick<Invoice, 'id' | 'visitId'>) =>
  queryOptions({
    queryKey: [visitId ? 'visit-invoice' : 'sale', me.practice.id, visitId ?? id] as const,
    queryFn: () => (visitId ? readVisitInvoice(me, visitId) : readSale(me, id)),
  })

export const visitInvoiceQuery = (me: Me, visitId: string) => shownInvoiceQuery(me, { id: '', visitId })

async function readVisitInvoice(me: Me, visitId: string): Promise<Invoice | null> {
  const { data, response } = await api.GET('/api/p/{practiceId}/visits/{visitId}/invoice', {
    params: { ...practiceParams(me), path: { practiceId: me.practice.id, visitId } },
  })
  if (!data) throw new Error(`visit invoice answered ${response.status}`)
  return data.invoice
}

async function readSale(me: Me, invoiceId: string): Promise<Invoice | null> {
  const { data, response } = await api.GET('/api/p/{practiceId}/invoices/{invoiceId}', {
    params: { ...practiceParams(me), path: { practiceId: me.practice.id, invoiceId } },
  })
  if (response.status === 404) return null
  if (!data) throw new Error(`sale answered ${response.status}`)
  return data
}
