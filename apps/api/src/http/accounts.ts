import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  CLIENTS_FOUND_MAX,
  ClientAccount,
  ClientPath,
  ClientPaymentPath,
  ClientSearch,
  ClientsFound,
  FiscalReceipt,
  FiscalReceiptPath,
  NewFiscalReceipt,
  NewPayment,
  NewRefund,
  PracticeHeaders,
  PracticePath,
  RefundPath,
} from '@vetora/contracts'
import type { Context } from 'hono'
import {
  type ClientBalance,
  clientAccount,
  clientBalances,
  debtors,
  recordReceipt,
  refundPayment,
  takeClientPayment,
} from '../modules/billing/index.js'
import { type ClientCard, clientCard, clientCards, findClients } from '../modules/client/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { debtBody, paymentInput, paymentRefused } from './payments.js'
import { practiceRoute, refusals } from './practice-context.js'

/**
 * A client's money without a visit (#62; spec #59, "Routes for the client"; stories 8 to 11, 18), behind the action
 * whoever invoices performs, so a groomer reads none of it: finding clients, one's account, a payment on what they owe,
 * the number of a payment's fiscal receipt (BL-4), and a payment given back, by a manager or a receptionist (#63). A name or a phone travels in a body (spec 0001, "API
 * conventions").
 */

export const clientSearchRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/clients/search',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: 'Find clients',
  description:
    'With a letter in the text, the clients whose name holds each word of it, in Azerbaijani letters or the Latin ones typed for them; with digits alone, those with a phone that holds them, however it is written; both by name. With nothing typed, the clients who owe, the most first. Each with their balance, and at most 50. A POST, so nothing personal reaches a URL.',
  request: {
    params: PracticePath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: ClientSearch } }, required: true },
  },
  responses: {
    200: { description: 'The clients', content: { 'application/json': { schema: ClientsFound } } },
    ...refusals,
  },
})

/** What a search answers, one more asked for than shown, which says whether there are more. */
async function found(text: string): Promise<{ card: ClientCard; balance: ClientBalance | undefined }[]> {
  const asked = CLIENTS_FOUND_MAX + 1
  if (text !== '') {
    const cards = await findClients(text, asked)
    const balances = await clientBalances(cards.map(({ id }) => id))
    return cards.map((card) => ({ card, balance: balances.get(card.id) }))
  }
  const owing = await debtors(asked)
  const cards = await clientCards([...owing.keys()])
  // The key holds the client, whom only an import taken back deletes (ADR 0021).
  return [...owing].flatMap(([id, balance]) => {
    const card = cards.get(id)
    return card ? [{ card, balance }] : []
  })
}

export const searchClients: RouteHandler<typeof clientSearchRoute, Env> = async (c) => {
  const rows = await found(c.req.valid('json').text)
  return c.json(
    {
      clients: rows.slice(0, CLIENTS_FOUND_MAX).map(({ card, balance }) => ({
        ...card,
        balance: balance ? { ...balance, amountMinor: Number(balance.amountMinor) } : null,
      })),
      more: rows.length > CLIENTS_FOUND_MAX,
    },
    200,
  )
}

export const clientAccountRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/clients/{clientId}/account',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: "A client's account",
  description:
    "The client's balance, their issued invoices not paid in full, and every entry of their ledger, the oldest first, each with the balance after it: the last one's is the client's.",
  request: { params: ClientPath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The account', content: { 'application/json': { schema: ClientAccount } } },
    404: { description: 'No such client (problem details)' },
    ...refusals,
  },
})

/** The account as it stands; undefined when there is no such client. */
async function accountBody(clientId: string): Promise<ClientAccount | undefined> {
  const client = await clientCard(clientId)
  if (!client) return undefined
  const { balanceMinor, debt, entries } = await clientAccount(clientId)
  return {
    client,
    balanceMinor: Number(balanceMinor),
    debt: debtBody(debt),
    entries: entries.map((entry) => ({
      ...entry,
      occurredAt: entry.occurredAt.toISOString(),
      amountMinor: Number(entry.amountMinor),
      balanceAfterMinor: Number(entry.balanceAfterMinor),
      payment: entry.payment && {
        ...entry.payment,
        unusedMinor: Number(entry.payment.unusedMinor),
        settled: entry.payment.settled.map((item) => ({ ...item, remainderMinor: Number(item.remainderMinor) })),
      },
    })),
  }
}

export const getClientAccount: RouteHandler<typeof clientAccountRoute, Env> = async (c) => {
  const account = await accountBody(c.req.valid('param').clientId)
  return account ? c.json(account, 200) : problem(c, 404, 'No such client')
}

/** The account after money moved on it, whose client is there. */
async function accountAnswer(c: Context<Env>, clientId: string) {
  const account = await accountBody(clientId)
  if (!account) throw new Error('a client whose money moved is not there')
  return c.json(account, 200)
}

export const clientPaymentRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/clients/{clientId}/payments/{paymentId}',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: 'Take payment from a client',
  description:
    "Takes a payment with no visit, at the request's location: it settles the client's issued invoices, the oldest first, and what is above them stays as a Prepayment. The payment id is a UUID v7 the client generates: the same request again changes nothing.",
  request: {
    params: ClientPaymentPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewPayment } }, required: true },
  },
  responses: {
    200: {
      description: 'Taken: the account as it now stands',
      content: { 'application/json': { schema: ClientAccount } },
    },
    404: { description: 'No such client (problem details)' },
    409: {
      description:
        'The client no longer owes what the person read (problem details naming `owedMinor` in `errors`), or the payment id is another payment (naming `paymentId`)',
    },
    ...refusals,
  },
})

export const putClientPayment: RouteHandler<typeof clientPaymentRoute, Env> = async (c) => {
  const { clientId, paymentId } = c.req.valid('param')
  const outcome = await takeClientPayment(clientId, paymentInput(paymentId, c.req.valid('json')))
  switch (outcome.status) {
    case 'missing':
      return problem(c, 404, 'No such client')
    case 'taken':
    case 'debt-changed':
      return paymentRefused(c, outcome.status)
    case 'paid':
    case 'existing':
      return accountAnswer(c, clientId)
  }
}

export const refundRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/payments/{paymentId}/refunds/{refundId}',
  middleware: [practiceRoute('refundPayments')],
  summary: 'Refund a payment',
  description:
    'Gives a payment back, whole or in part, with why, as a payment of its own below zero: what no invoice took of it first, then what it settled, the newest invoice first, which the client owes again. The refund id is a UUID v7 the client generates: the same request again changes nothing.',
  request: {
    params: RefundPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewRefund } }, required: true },
  },
  responses: {
    200: {
      description: 'Refunded: the account as it now stands',
      content: { 'application/json': { schema: ClientAccount } },
    },
    404: { description: 'No such payment, or a refund itself (problem details)' },
    409: {
      description:
        'More than what is left of the payment (problem details naming `amountMinor` in `errors`), or the refund id is another payment',
    },
    ...refusals,
  },
})

export const putRefund: RouteHandler<typeof refundRoute, Env> = async (c) => {
  const { paymentId, refundId } = c.req.valid('param')
  const { amountMinor, ...body } = c.req.valid('json')
  const outcome = await refundPayment({ id: refundId, paymentId, amountMinor: BigInt(amountMinor), ...body })
  switch (outcome.status) {
    case 'missing':
      return problem(c, 404, 'No such payment')
    case 'taken':
      return problem(c, 409, 'The refund id is another payment')
    case 'above':
      return problem(c, 409, 'More than what is left of the payment', {
        errors: [{ path: ['amountMinor'], code: 'refund_above', message: 'Read what is left of the payment again' }],
      })
    case 'refunded':
    case 'existing':
      return accountAnswer(c, outcome.clientId)
  }
}

export const fiscalReceiptRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/payments/{paymentId}/fiscal-receipts/{receiptId}',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: "Record a payment's fiscal receipt",
  description:
    "Records the number the clinic's cash register printed for a payment, or corrects the one that stands, which the request names: the old one is kept, replaced. The receipt id is a UUID v7 the client generates: the same request again changes nothing.",
  request: {
    params: FiscalReceiptPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewFiscalReceipt } }, required: true },
  },
  responses: {
    200: { description: 'The receipt that now stands', content: { 'application/json': { schema: FiscalReceipt } } },
    404: { description: 'No such payment (problem details)' },
    409: {
      description:
        'Another number was recorded since the person read it (problem details naming `replacesId` in `errors`), or the receipt id is another receipt',
    },
    ...refusals,
  },
})

export const putFiscalReceipt: RouteHandler<typeof fiscalReceiptRoute, Env> = async (c) => {
  const { paymentId, receiptId } = c.req.valid('param')
  const outcome = await recordReceipt({ id: receiptId, paymentId, ...c.req.valid('json') })
  switch (outcome.status) {
    case 'missing':
      return problem(c, 404, 'No such payment')
    case 'taken':
      return problem(c, 409, 'The receipt id is another receipt')
    case 'changed':
      return problem(c, 409, 'The fiscal receipt changed since it was read', {
        errors: [{ path: ['replacesId'], code: 'receipt_changed', message: "Read the payment's receipt again" }],
      })
    case 'recorded':
    case 'existing':
      return c.json(outcome.receipt, 200)
  }
}
