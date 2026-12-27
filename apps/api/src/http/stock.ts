import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  Delivery,
  type DeliveryLine,
  type DeliveryLineRefusal,
  DeliveryPath,
  MOVEMENTS_SHOWN,
  NewDelivery,
  PracticeHeaders,
  PracticePath,
  ProductPath,
  ProductStock,
  Stock,
  StockPlaces,
} from '@vetora/contracts'
import { productStock, receiveDelivery, stockList, stockPlaces } from '../modules/inventory/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'

/**
 * The stock of the request's location (spec #68): what there is, and a product's batches and movements (#69), the places
 * it is kept in, and a delivery taken in (#70).
 */

export const stockRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/stock',
  middleware: [practiceRoute('readMedicines')],
  summary: 'The stock',
  description:
    "Every product in use, and any other with some left, with what can be used of it at the request's location, what is expired and still there, and its nearest expiry.",
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The stock', content: { 'application/json': { schema: Stock } } },
    ...refusals,
  },
})

export const productStockRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/stock/products/{productId}',
  middleware: [practiceRoute('readMedicines')],
  summary: "A product's stock",
  description:
    "A product's batches at the request's location, the first to expire first, and its last movements there, the newest first, each with who made it and why.",
  request: { params: ProductPath, headers: PracticeHeaders },
  responses: {
    200: { description: 'Its stock', content: { 'application/json': { schema: ProductStock } } },
    404: { description: 'No such product (problem details)' },
    ...refusals,
  },
})

export const stockPlacesRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/stock/places',
  middleware: [practiceRoute('readMedicines')],
  summary: 'The places stock is kept in',
  description: 'The stock locations in use of every branch, each saying whether the request acts at its branch.',
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The places', content: { 'application/json': { schema: StockPlaces } } },
    ...refusals,
  },
})

export const receiveDeliveryRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/stock/receipts/{receiptId}',
  middleware: [practiceRoute('keepStock')],
  summary: 'Take a delivery into stock',
  description:
    "Takes a delivery in at a place of the request's location, all of it or nothing: a batch already there is topped up, and a controlled product enters its register. The receipt id is a UUID v7 the client generates: the same request again changes nothing.",
  request: {
    params: DeliveryPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewDelivery } }, required: true },
  },
  responses: {
    200: { description: 'In stock', content: { 'application/json': { schema: Delivery } } },
    409: {
      description:
        "The supplier's document was received before (`already_received`), the place is not in use (`no_place`), or lines are refused, each named in `errors` with why; or the id is another delivery (`taken`)",
    },
    ...refusals,
  },
})

export const getStock: RouteHandler<typeof stockRoute, Env> = async (c) => c.json(await stockList(), 200)

export const getProductStock: RouteHandler<typeof productStockRoute, Env> = async (c) => {
  const found = await productStock(c.req.valid('param').productId, MOVEMENTS_SHOWN)
  if (!found) return problem(c, 404, 'No such product')
  return c.json(
    {
      ...found,
      movements: found.movements.map(({ occurredAt, delivery, ...movement }) => ({
        ...movement,
        occurredAt: occurredAt.toISOString(),
        delivery: delivery && { supplier: delivery.supplier, documentNumber: delivery.documentNumber },
      })),
    },
    200,
  )
}

export const getStockPlaces: RouteHandler<typeof stockPlacesRoute, Env> = async (c) =>
  c.json({ places: await stockPlaces() }, 200)

/** The field of a line that a refusal is about, with its code. */
const lineRefusals = {
  'unknown-product': ['productId', 'unknown_product'],
  expired: ['expiryOn', 'expired'],
  'expiry-differs': ['expiryOn', 'expiry_differs'],
  quarantined: ['batchNumber', 'quarantined'],
} as const satisfies Record<string, readonly [keyof DeliveryLine, DeliveryLineRefusal]>

export const putDelivery: RouteHandler<typeof receiveDeliveryRoute, Env> = async (c) => {
  const { receiptId } = c.req.valid('param')
  const { lines, ...delivery } = c.req.valid('json')
  const outcome = await receiveDelivery({
    ...delivery,
    id: receiptId,
    lines: lines.map(({ batchNumber, costTotalMinor, ...line }) => ({
      ...line,
      lotNumber: batchNumber,
      costTotalMinor: costTotalMinor === null ? null : BigInt(costTotalMinor),
    })),
  })
  const refuse = (title: string, path: (string | number)[], code: string) =>
    problem(c, 409, title, { errors: [{ path, code, message: title }] })
  switch (outcome.status) {
    case 'received':
      return c.json({ id: receiptId, lines: lines.length }, 200)
    case 'taken':
      return refuse('The receipt id is another delivery', [], 'taken')
    case 'no-place':
      return refuse('No such place in use at the location', ['placeId'], 'no_place')
    case 'already-received':
      return refuse('This document of the supplier was received before', ['documentNumber'], 'already_received')
    case 'line-refused': {
      const [field, code] = lineRefusals[outcome.problem]
      return refuse('A line is refused', ['lines', outcome.line, field], code)
    }
  }
}
