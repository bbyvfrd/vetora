import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  InvoiceChangeHeaders,
  InvoicePath,
  InvoicePayments,
  InvoiceRefundPath,
  NewRefund,
  PracticeHeaders,
  PracticePath,
  SaleProducts,
  Sales,
  SalesQuery,
  versionOfTag,
} from '@vetora/contracts'
import { discardSale, invoicePayments, refundSale, salesOf } from '../modules/billing/index.js'
import { clientNames } from '../modules/client/index.js'
import { saleProducts } from '../modules/inventory/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { answer, invoiceContent } from './invoices.js'
import { practiceRoute, refusals } from './practice-context.js'

/**
 * Sales over the counter (spec #75; BL-1, ADR 0014): the products to sell, the day's sales, the payments of an invoice, and,
 * while a sale is corrected (#77), its money given back and the sale cancelled. A sale is an invoice with no visit, which
 * the invoice's own routes create, change, issue and take payment for (`invoices.ts`, `payments.ts`).
 */

export const saleProductsRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/sales/products',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: 'The products to sell',
  description:
    'The products in use, each with its price and what can be sold of it at this location; those that need a prescription are marked, since they are dispensed and never sold.',
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The products', content: { 'application/json': { schema: SaleProducts } } },
    ...refusals,
  },
})

export const getSaleProducts: RouteHandler<typeof saleProductsRoute, Env> = async (c) => {
  const products = await saleProducts()
  return c.json({ products: products.map((item) => ({ ...item, priceMinor: Number(item.priceMinor) })) }, 200)
}

export const salesRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/sales',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: "A day's sales",
  description:
    'The sales over the counter issued at this location on a day, today when none is named, the newest first, and before them those not finished, of any day.',
  request: { params: PracticePath, headers: PracticeHeaders, query: SalesQuery },
  responses: {
    200: { description: 'The sales', content: { 'application/json': { schema: Sales } } },
    ...refusals,
  },
})

export const getSales: RouteHandler<typeof salesRoute, Env> = async (c) => {
  const { day, sales } = await salesOf(c.req.valid('query').day)
  const clients = await clientNames([...new Set(sales.flatMap(({ clientId }) => clientId ?? []))])
  return c.json(
    {
      day,
      sales: sales.map(({ clientId, at, totalMinor, remainderMinor, ...sale }) => ({
        ...sale,
        at: at.toISOString(),
        client: clients.get(clientId ?? '') ?? null,
        totalMinor: Number(totalMinor),
        remainderMinor: Number(remainderMinor),
      })),
    },
    200,
  )
}

export const invoicePaymentsRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/invoices/{invoiceId}/payments',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: "An invoice's payments",
  description:
    'The payments that settle an invoice, or that are held for it while it corrects one, the newest first, each with its fiscal receipt. An invoice nobody paid has none.',
  request: { params: InvoicePath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The payments', content: { 'application/json': { schema: InvoicePayments } } },
    ...refusals,
  },
})

export const getInvoicePayments: RouteHandler<typeof invoicePaymentsRoute, Env> = async (c) => {
  const payments = await invoicePayments(c.req.valid('param').invoiceId)
  return c.json(
    {
      payments: payments.map(({ occurredAt, amountMinor, ...paid }) => ({
        ...paid,
        occurredAt: occurredAt.toISOString(),
        amountMinor: Number(amountMinor),
      })),
    },
    200,
  )
}

export const saleRefundRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/invoices/{invoiceId}/refunds/{refundId}',
  middleware: [practiceRoute('refundPayments')],
  summary: 'Refund a sale being corrected',
  description:
    'Gives back money held for the draft that corrects a sale to nobody named, with why, from its payments, the newest first. The refund id is a UUID v7 the client generates: the same request again changes nothing.',
  request: {
    params: InvoiceRefundPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewRefund } }, required: true },
  },
  responses: {
    200: { description: 'Refunded: the sale as it now stands', ...invoiceContent },
    404: { description: 'No such invoice, or a discarded one (problem details)' },
    409: {
      description:
        'More than what is held for it (problem details naming `amountMinor` in `errors`), it is not such a draft, or the refund id is another payment',
    },
    ...refusals,
  },
})

export const putSaleRefund: RouteHandler<typeof saleRefundRoute, Env> = async (c) => {
  const { invoiceId, refundId } = c.req.valid('param')
  const { amountMinor, ...body } = c.req.valid('json')
  const outcome = await refundSale({ invoiceId, id: refundId, amountMinor: BigInt(amountMinor), ...body })
  switch (outcome.status) {
    case 'missing':
      return problem(c, 404, 'No such invoice')
    case 'taken':
      return problem(c, 409, 'The refund id is another payment')
    case 'not-held':
      return problem(c, 409, 'The invoice is no sale being corrected with nobody named')
    case 'above':
      return problem(c, 409, 'More than what is held for the sale', {
        errors: [{ path: ['amountMinor'], code: 'refund_above', message: 'Read what was paid again' }],
      })
    case 'refunded':
      return answer(c, outcome.invoice)
  }
}

export const discardRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/invoices/{invoiceId}/discard',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: 'Cancel a sale',
  description:
    "Cancels a sale that is a draft against its version in If-Match. What was paid of the sale it corrects is its client's again, a Prepayment; with nobody named it is refunded first. A sale cancelled already stays so.",
  request: { params: InvoicePath, headers: InvoiceChangeHeaders },
  responses: {
    204: { description: 'Cancelled' },
    404: { description: 'No such invoice (problem details)' },
    409: {
      description:
        "It is issued, or a visit's, or what was paid of it is to be refunded first (problem details naming `paid` in `errors`)",
    },
    412: { description: 'Another change came first: the version is stale (problem details)' },
    ...refusals,
  },
})

export const postDiscard: RouteHandler<typeof discardRoute, Env> = async (c) => {
  const outcome = await discardSale(c.req.valid('param').invoiceId, versionOfTag(c.req.valid('header')['if-match']))
  switch (outcome.status) {
    case 'missing':
      return problem(c, 404, 'No such invoice')
    case 'stale':
      return problem(c, 412, 'The invoice changed since it was read')
    case 'fixed':
      return problem(c, 409, "The invoice is issued, or a visit's")
    case 'paid':
      return problem(c, 409, 'What was paid of it is refunded first', {
        errors: [{ path: ['paidMinor'], code: 'paid', message: 'Refund what was paid' }],
      })
    case 'discarded':
      return c.body(null, 204)
  }
}
