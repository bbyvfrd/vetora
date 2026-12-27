import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import { DayClosePath, NewDayClose, PracticeHeaders, PracticePath, Till, TillQuery } from '@vetora/contracts'
import { closeDay, type TillDay, tillDay } from '../modules/billing/index.js'
import { clientNames } from '../modules/client/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'

/**
 * The till (#64; spec #59, stories 15 to 18): a day's totals and payments at the request's location, and its close, by
 * a manager or a receptionist.
 */

const tillContent = { content: { 'application/json': { schema: Till } } } as const

export const tillRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/till',
  middleware: [practiceRoute('closeDay')],
  summary: 'A day of the till',
  description:
    "What the request's location took on a day, today unless one is named, by method and less what it refunded, with the payments, how the day was closed when it is, and the earlier days that took money and are still open.",
  request: { params: PracticePath, query: TillQuery, headers: PracticeHeaders },
  responses: { 200: { description: 'The day', ...tillContent }, ...refusals },
})

export const closeDayRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/till/closes/{closeId}',
  middleware: [practiceRoute('closeDay')],
  summary: 'Close a day of the till',
  description:
    "Closes a day at the request's location with the cash counted, once: a payment taken after it counts in the next day. It names the day's cash as the person read it, so a payment taken since is not missed. The close id is a UUID v7 the client generates: the same request again changes nothing.",
  request: {
    params: DayClosePath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewDayClose } }, required: true },
  },
  responses: {
    200: { description: 'Closed: the day as it now stands', ...tillContent },
    409: {
      description:
        "The day's cash changed since it was read, or the day is closed already or has not come (problem details naming the field in `errors`), or the close id is another close",
    },
    ...refusals,
  },
})

/** What was taken by method, on the wire. */
export const asTotals = ({ cash, card, transfer }: TillDay['totals']): Till['totals'] => ({
  cashMinor: Number(cash),
  cardMinor: Number(card),
  transferMinor: Number(transfer),
})

/** A day of the till on the wire, each payment with its client's name. */
async function asJson({ totals, payments, close, ...day }: TillDay): Promise<Till> {
  const clients = await clientNames([...new Set(payments.flatMap(({ clientId }) => clientId ?? []))])
  return {
    ...day,
    totals: asTotals(totals),
    payments: payments.map(({ clientId, occurredAt, amountMinor, ...payment }) => ({
      ...payment,
      occurredAt: occurredAt.toISOString(),
      amountMinor: Number(amountMinor),
      client: clients.get(clientId ?? '') ?? null,
    })),
    close: close && {
      ...close,
      countedCashMinor: Number(close.countedCashMinor),
      differenceMinor: Number(close.differenceMinor),
      closedAt: close.closedAt.toISOString(),
    },
  }
}

export const getTill: RouteHandler<typeof tillRoute, Env> = async (c) =>
  c.json(await asJson(await tillDay(c.req.valid('query').day)), 200)

export const putDayClose: RouteHandler<typeof closeDayRoute, Env> = async (c) => {
  const { expectedCashMinor, countedCashMinor, ...body } = c.req.valid('json')
  const outcome = await closeDay({
    id: c.req.valid('param').closeId,
    expectedCashMinor: BigInt(expectedCashMinor),
    countedCashMinor: BigInt(countedCashMinor),
    ...body,
  })
  switch (outcome.status) {
    case 'taken':
      return problem(c, 409, 'The close id is another close')
    case 'closed-already':
      return problem(c, 409, 'The day is closed', {
        errors: [{ path: ['day'], code: 'day_closed', message: 'Read the day again' }],
      })
    case 'to-come':
      return problem(c, 409, 'The day has not come', {
        errors: [{ path: ['day'], code: 'day_to_come', message: 'Close today, or a day before it' }],
      })
    case 'cash-changed':
      return problem(c, 409, "The day's cash changed since it was read", {
        errors: [{ path: ['expectedCashMinor'], code: 'cash_changed', message: 'Read the day again' }],
      })
    case 'closed':
      return c.json(await asJson(await tillDay(outcome.day)), 200)
  }
}
