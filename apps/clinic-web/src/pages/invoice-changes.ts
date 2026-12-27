import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  type Discount,
  type Invoice,
  type InvoiceCorrection,
  type Me,
  type NewInvoice,
  versionTag,
} from '@vetora/contracts'
import { clientAccountQuery } from '../api/accounts'
import { api } from '../api/client'
import { shownInvoiceQuery } from '../api/invoices'
import { practiceParams } from '../api/practice'
import { salesKey } from '../api/sales'
import { stockKey } from '../api/stock'
import { visitQuery, visitsTodayQuery } from '../api/visits'
import { uuidv7 } from '../ids'
import { useChanges } from './changes'

/**
 * An invoice and its changes, a visit's (#25) or a sale's (#76), as the page that shows it works on it: each change
 * after the answer of the one before, against the version that answer had, so quick clicks never refuse each other.
 */

/** What an invoice is made for, before it has a line: the first one creates it under this id, so a retry changes nothing. */
export type InvoiceStart =
  | { id: string; visitId: string; patientId: string; clientId: string }
  | { id: string; visitId: null; clientId: string | null }

/** What a line charges for: a service of the price list, or a product sold without a prescription. */
export type Charged = { serviceId: string } | { productId: string }

export function useInvoice(me: Me, start: InvoiceStart) {
  const queryClient = useQueryClient()
  const shown = shownInvoiceQuery(me, start)
  const query = useQuery(shown)
  const { send, problem, clearProblem } = useChanges<Invoice>(
    (answer) => queryClient.setQueryData(shownInvoiceQuery(me, answer).queryKey, answer),
    // Gone: a colleague cancelled it, or took the line off.
    [404, 412],
  )
  const { header } = practiceParams(me)
  const practiceId = me.practice.id

  /** The invoice as the last change left it, read when a change is sent, not when it was asked for. */
  const latest = () => queryClient.getQueryData(shown.queryKey) ?? null
  const paramsOf = (stored: Invoice) => ({
    header: { ...header, 'if-match': versionTag(stored.version) },
    path: { practiceId, invoiceId: stored.id },
  })
  const change = (
    work: (
      stored: Invoice,
      params: ReturnType<typeof paramsOf>,
    ) => Promise<{ data?: Invoice; error?: unknown; response: Response }>,
  ) =>
    send(async () => {
      const stored = latest()
      if (!stored) throw new Error('a change to an invoice that is not there')
      return work(stored, paramsOf(stored))
    })
  const refresh = () => refreshAround(queryClient, me, latest() ?? start)

  const putQuantity = (params: ReturnType<typeof paramsOf>, lineId: string, quantity: number) =>
    api.PUT('/api/p/{practiceId}/invoices/{invoiceId}/lines/{lineId}/quantity', {
      params: { ...params, path: { ...params.path, lineId } },
      body: { quantity },
    })

  return {
    start,
    query,
    /** The invoice; null before its first line, undefined while it loads. */
    current: query.data,
    problem,
    /** After a 412: the invoice as it now stands, and the problem gone. */
    reload: async () => {
      await query.refetch()
      clearProblem()
    },

    /** A line of it, the invoice itself when there is none yet, or one more of the line that charges for it already. */
    add: (charged: Charged) =>
      send(async () => {
        const stored = latest()
        if (!stored) {
          const created = await api.PUT('/api/p/{practiceId}/invoices/{invoiceId}', {
            params: { header, path: { practiceId, invoiceId: start.id } },
            // openapi-fetch takes a field that is only ever null, a sale's visit, for one the server alone writes.
            body: firstOf(start, { id: uuidv7(), quantity: 1, ...charged }) as Extract<NewInvoice, { visitId: string }>,
          })
          refresh()
          return created
        }
        const params = paramsOf(stored)
        const line = stored.lines.find((item) =>
          'serviceId' in charged
            ? item.serviceId === charged.serviceId
            : item.kind === 'sale' && item.productId === charged.productId,
        )
        if (line) return putQuantity(params, line.id, line.quantity + 1)
        return api.PUT('/api/p/{practiceId}/invoices/{invoiceId}/lines/{lineId}', {
          params: { ...params, path: { ...params.path, lineId: uuidv7() } },
          body: { ...charged, quantity: 1 },
        })
      }),

    setQuantity: (lineId: string, quantity: number) => change((_, params) => putQuantity(params, lineId, quantity)),

    remove: (lineId: string) =>
      change((_, params) =>
        api.POST('/api/p/{practiceId}/invoices/{invoiceId}/lines/{lineId}/remove', {
          params: { ...params, path: { ...params.path, lineId } },
        }),
      ),

    /** The discount of a line, or of the whole invoice when none is named; null takes it away. */
    discount: (lineId: string | null, given: Discount | null) =>
      change((_, params) =>
        lineId === null
          ? api.PUT('/api/p/{practiceId}/invoices/{invoiceId}/discount', { params, body: { discount: given } })
          : api.PUT('/api/p/{practiceId}/invoices/{invoiceId}/lines/{lineId}/discount', {
              params: { ...params, path: { ...params.path, lineId } },
              body: { discount: given },
            }),
      ),

    /** Who a sale is to; null for nobody named. */
    setClient: (clientId: string | null) =>
      change((_, params) => api.PUT('/api/p/{practiceId}/invoices/{invoiceId}/client', { params, body: { clientId } })),

    issue: async () => {
      const issued = await change((_, params) => api.POST('/api/p/{practiceId}/invoices/{invoiceId}/issue', { params }))
      refresh()
      // Refused, there may be less in stock than its lines say.
      if (!issued) await query.refetch()
      return issued
    },

    /** The issued invoice corrected into a draft (#63), which takes its place: a sale's under its own id. */
    correct: async (correction: InvoiceCorrection) => {
      const corrected = await change((_, params) =>
        api.POST('/api/p/{practiceId}/invoices/{invoiceId}/correct', { params, body: correction }),
      )
      if (corrected) refresh()
      return corrected
    },
  }
}

export type ShownInvoice = ReturnType<typeof useInvoice>

/** The invoice's first line with what it is made for. */
function firstOf(start: InvoiceStart, line: { id: string; quantity: number } & Charged): NewInvoice {
  if (start.visitId !== null) {
    const { visitId, patientId, clientId } = start
    return { visitId, patientId, clientId, line }
  }
  if (!('productId' in line)) throw new Error('a sale is of products')
  return { visitId: null, clientId: start.clientId, line }
}

/**
 * Everything else that shows what a change to an invoice moved: the stock, the sales and its client's account, and
 * for a visit's, its owner's Balance due and Visits today.
 */
export function refreshAround(
  queryClient: QueryClient,
  me: Me,
  { visitId, clientId }: Pick<Invoice, 'visitId' | 'clientId'>,
) {
  void queryClient.invalidateQueries({ queryKey: salesKey(me) })
  void queryClient.invalidateQueries({ queryKey: stockKey(me) })
  if (clientId) void queryClient.invalidateQueries({ queryKey: clientAccountQuery(me, clientId).queryKey })
  if (!visitId) return
  void queryClient.invalidateQueries({ queryKey: visitQuery(me, visitId).queryKey })
  void queryClient.invalidateQueries({ queryKey: visitsTodayQuery(me).queryKey })
}
