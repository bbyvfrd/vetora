import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  ClientDebt,
  ClientPath,
  InvoiceChangeHeaders,
  NewPayment,
  PaymentPath,
  PracticeHeaders,
  versionOfTag,
} from '@vetora/contracts'
import type { Context } from 'hono'
import { clientDebt, type ClientDebt as Debt, type PaymentInput, takePayment } from '../modules/billing/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { answer, invoiceContent, issueRefused } from './invoices.js'
import { practiceRoute, refusals } from './practice-context.js'

/**
 * Take payment (#26; spec #18, "Visit and money behaviour": Take payment; stories 62 to 67), behind the request
 * context with the action whoever invoices performs (a receptionist, an assistant, a vet, the manager). One request,
 * one transaction: a draft invoice issued, then the payment, its ledger entry and its allocation. The payment carries
 * its UUID v7, so a retry changes nothing, the invoice's version in `If-Match`, and what the client owed in all as the
 * person read it, so a debt someone else took meanwhile is not taken twice (409). An amount of zero is the
 * validation's 400. A sale to nobody named is paid in full (#76). What a client owes, and what they paid ahead, is read before it (#61).
 */

export const clientDebtRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/clients/{clientId}/debt',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: 'What a client owes',
  description:
    "The client's issued invoices that are not paid in full, the oldest first, and what they paid that no invoice has taken yet. A client nothing was charged to owes nothing.",
  request: { params: ClientPath, headers: PracticeHeaders },
  responses: {
    200: { description: 'What a payment would settle', content: { 'application/json': { schema: ClientDebt } } },
    ...refusals,
  },
})

/** A debt as both the dialog's route and the account answer it. */
export const debtBody = ({ unpaid, prepaymentMinor, held, currency }: Debt): ClientDebt => ({
  unpaid: unpaid.map((item) => ({
    ...item,
    issuedAt: item.issuedAt.toISOString(),
    remainderMinor: Number(item.remainderMinor),
  })),
  prepaymentMinor: Number(prepaymentMinor),
  held: held.map(({ invoiceId, amountMinor }) => ({ invoiceId, amountMinor: Number(amountMinor) })),
  currency,
})

export const getClientDebt: RouteHandler<typeof clientDebtRoute, Env> = async (c) =>
  c.json(debtBody(await clientDebt(c.req.valid('param').clientId)), 200)

/** A payment as the request sends it, of an invoice or of a client. */
export const paymentInput = (id: string, body: NewPayment): PaymentInput => ({
  id,
  amountMinor: BigInt(body.amountMinor),
  method: body.method,
  receivedMinor: body.receivedMinor === null ? null : BigInt(body.receivedMinor),
  owedMinor: BigInt(body.owedMinor),
  fiscalReceiptNumber: body.fiscalReceiptNumber,
})

/** The 409 of a payment, naming the field it is about. */
export const paymentRefused = (c: Context<Env>, why: 'taken' | 'debt-changed') =>
  why === 'taken'
    ? problem(c, 409, 'The payment id is another payment', {
        errors: [{ path: ['paymentId'], code: 'payment_taken', message: 'A payment was recorded under this id' }],
      })
    : problem(c, 409, 'What the client owes changed since it was read', {
        errors: [{ path: ['owedMinor'], code: 'debt_changed', message: 'Read what the client owes again' }],
      })

export const takePaymentRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/invoices/{invoiceId}/payments/{paymentId}',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: 'Take payment',
  description:
    "Takes a payment for the invoice against its version in If-Match, in one transaction: the invoice issued first when it is a draft, then the payment (now, at the request's location, received by the actor), the client's ledger entry, and what it settles: this invoice, then the client's other issued ones, oldest first. What is above all that stays as a Prepayment, which their next invoice takes when it is issued. An invoice with no client takes exactly what is left of it. The payment id is a UUID v7 the client generates: the same request again changes nothing.",
  request: {
    params: PaymentPath,
    headers: InvoiceChangeHeaders,
    body: { content: { 'application/json': { schema: NewPayment } }, required: true },
  },
  responses: {
    200: { description: 'Taken: the invoice as it now stands', ...invoiceContent },
    404: { description: 'No such invoice, or a discarded one (problem details)' },
    409: {
      description:
        'The client no longer owes what the person read (problem details naming `owedMinor` in `errors`), there is not enough of what the draft sells (naming its lines), the payment id is another payment, or a rule of the record refused it (problem details naming the rule)',
    },
    412: { description: 'Another change came first: the version is stale (problem details)' },
    ...refusals,
  },
})

export const putPayment: RouteHandler<typeof takePaymentRoute, Env> = async (c) => {
  const { invoiceId, paymentId } = c.req.valid('param')
  const outcome = await takePayment({
    invoiceId,
    version: versionOfTag(c.req.valid('header')['if-match']),
    payment: paymentInput(paymentId, c.req.valid('json')),
  })
  switch (outcome.status) {
    case 'missing':
      return problem(c, 404, 'No such invoice')
    case 'stale':
      return problem(c, 412, 'The invoice changed since it was read')
    case 'taken':
    case 'debt-changed':
      return paymentRefused(c, outcome.status)
    case 'short':
    case 'unpaid':
    case 'overpaid':
      return issueRefused(c, outcome)
    case 'paid':
    case 'existing':
      return answer(c, outcome.invoice)
  }
}
