import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  Counted,
  NewStockCount,
  NewStockPlace,
  NewTransfer,
  NewWriteOff,
  PracticeHeaders,
  PracticePath,
  type StockChangeRefusal,
  StockCount,
  StockCountClose,
  StockCountLinePath,
  StockCountPath,
  StockPlacePath,
  StockPlaces,
  StockSaved,
  TransferPath,
  WriteOffPath,
} from '@vetora/contracts'
import type { Context } from 'hono'
import {
  closeCount,
  countById,
  openCount,
  type StockChangeOutcome,
  saveCounted,
  savePlace,
  stockPlaces,
  transferStock,
  writeOff,
} from '../modules/inventory/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'

/**
 * Keeping the stock of the request's location right (spec #68; ADR 0013): the places it is kept in, writing part of a
 * batch off and moving it (#71), and counting a place (#72). Every id is the client's, so the same request again
 * changes nothing.
 */

const saved = { description: 'Saved', content: { 'application/json': { schema: StockSaved } } }

export const stockPlacesRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/stock/places',
  middleware: [practiceRoute('readMedicines')],
  summary: 'The places stock is kept in',
  description:
    'The stock locations in use of every branch, each saying whether the request acts at its branch, and the count of it that is open.',
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The places', content: { 'application/json': { schema: StockPlaces } } },
    ...refusals,
  },
})

export const saveStockPlaceRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/stock/places/{placeId}',
  middleware: [practiceRoute('keepStock')],
  summary: 'Add or rename a place stock is kept in',
  description:
    "Adds a place to the request's location, or gives one of its places another name and kind. The id of a new one is a UUID v7 the client generates.",
  request: {
    params: StockPlacePath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewStockPlace } }, required: true },
  },
  responses: {
    200: saved,
    409: {
      description:
        'The location has a place of this name (`name_taken`), or the id is a place that is not in use there (`taken`)',
    },
    ...refusals,
  },
})

export const writeOffRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/stock/lots/{lotId}/write-offs/{movementId}',
  middleware: [practiceRoute('keepStock')],
  summary: 'Write part of a batch off',
  description:
    "Takes what broke, expired or was lost out of a batch of the request's location, with why. The movement id is a UUID v7 the client generates.",
  request: {
    params: WriteOffPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewWriteOff } }, required: true },
  },
  responses: {
    200: saved,
    404: { description: "No such batch at the request's location (problem details)" },
    409: { description: 'The batch holds less (`more_than_on_hand`), or the id is another movement (`taken`)' },
    ...refusals,
  },
})

export const transferRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/stock/lots/{lotId}/transfers/{transferId}',
  middleware: [practiceRoute('keepStock')],
  summary: 'Move part of a batch to another place',
  description:
    "Moves part of a batch from the request's location to a place of any branch: the batch there is topped up, or made with the same expiry date and supplier. The transfer id is a UUID v7 the client generates.",
  request: {
    params: TransferPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewTransfer } }, required: true },
  },
  responses: {
    200: saved,
    404: { description: "No such batch at the request's location (problem details)" },
    409: {
      description:
        'The batch holds less (`more_than_on_hand`), the place is not in use (`no_place`) or is where the batch is (`same_place`), a batch is set aside (`quarantined`) or has another expiry date there (`expiry_differs`), each named in `errors`; or the id is another transfer (`taken`)',
    },
    ...refusals,
  },
})

export const openCountRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/stock/counts/{countId}',
  middleware: [practiceRoute('keepStock')],
  summary: 'Start counting a place',
  description:
    "Opens a count of a place of the request's location, one at a time. The count id is a UUID v7 the client generates.",
  request: {
    params: StockCountPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewStockCount } }, required: true },
  },
  responses: {
    200: saved,
    409: {
      description:
        'The place is being counted already (`already_open`) or is not in use (`no_place`), or the id is another count (`taken`)',
    },
    ...refusals,
  },
})

export const stockCountRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/stock/counts/{countId}',
  middleware: [practiceRoute('keepStock')],
  summary: 'A count',
  description:
    "A count of the request's location: every batch in the place with something in it or a number saved, and once it is closed what was counted.",
  request: { params: StockCountPath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The count', content: { 'application/json': { schema: StockCount } } },
    404: { description: 'No such count (problem details)' },
    ...refusals,
  },
})

export const saveCountedRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/stock/counts/{countId}/lines/{lotId}',
  middleware: [practiceRoute('keepStock')],
  summary: 'Save what was counted of a batch',
  description:
    'Saves what is on the shelf of one batch beside what it holds at that moment, or takes the number back with null. A number sent again is counted again.',
  request: {
    params: StockCountLinePath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: Counted } }, required: true },
  },
  responses: {
    200: saved,
    404: { description: 'No such count, or no such batch in its place (problem details)' },
    409: { description: 'The count is closed (`closed`)' },
    ...refusals,
  },
})

export const closeCountRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/stock/counts/{countId}/close',
  middleware: [practiceRoute('keepStock')],
  summary: 'Close a count',
  description:
    'Corrects each batch that differs by the difference, with the reason, and closes the count for good. Sent again by who closed it, it changes nothing.',
  request: {
    params: StockCountPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: StockCountClose } }, required: true },
  },
  responses: {
    200: saved,
    404: { description: 'No such count (problem details)' },
    409: {
      description:
        'Something differs and no reason is given (`reason_required`), or batches hold less by now than their difference takes, each named in `errors` by its id (`count_again`), or a colleague closed it (`closed`)',
    },
    ...refusals,
  },
})

/** A 409 that names one field, or none, and why. */
const refuse = (c: Context<Env>, title: string, field: string | null, code: string) =>
  problem(c, 409, title, { errors: [{ path: field === null ? [] : [field], code, message: title }] })

export const getStockPlaces: RouteHandler<typeof stockPlacesRoute, Env> = async (c) =>
  c.json({ places: await stockPlaces() }, 200)

export const putStockPlace: RouteHandler<typeof saveStockPlaceRoute, Env> = async (c) => {
  const { placeId: id } = c.req.valid('param')
  const { status } = await savePlace({ ...c.req.valid('json'), id })
  switch (status) {
    case 'saved':
      return c.json({ id }, 200)
    case 'name-taken':
      return refuse(c, 'The location has a place of this name', 'name', 'name_taken')
    case 'taken':
      return refuse(c, 'The id is a place that is not in use at the location', null, 'taken')
  }
}

/** The field a refused write off or transfer is about, its code, and what it says. */
const changeRefusals = {
  'more-than-on-hand': ['quantity', 'more_than_on_hand', 'The batch holds less'],
  'no-place': ['placeId', 'no_place', 'No such place in use'],
  'same-place': ['placeId', 'same_place', 'The batch is in that place already'],
  quarantined: ['placeId', 'quarantined', 'The batch is set aside, here or there'],
  'expiry-differs': ['placeId', 'expiry_differs', 'The place holds this batch with another expiry date'],
} as const satisfies Record<string, readonly [string, StockChangeRefusal, string]>

function refusedChange(c: Context<Env>, status: Exclude<StockChangeOutcome['status'], 'saved'>) {
  if (status === 'no-batch') return problem(c, 404, 'No such batch at the location')
  if (status === 'taken') return refuse(c, 'The id is another change', null, 'taken')
  const [field, code, title] = changeRefusals[status]
  return refuse(c, title, field, code)
}

export const putWriteOff: RouteHandler<typeof writeOffRoute, Env> = async (c) => {
  const { movementId: id, lotId } = c.req.valid('param')
  const { status } = await writeOff({ ...c.req.valid('json'), id, lotId })
  return status === 'saved' ? c.json({ id }, 200) : refusedChange(c, status)
}

export const putTransfer: RouteHandler<typeof transferRoute, Env> = async (c) => {
  const { transferId: id, lotId } = c.req.valid('param')
  const { status } = await transferStock({ ...c.req.valid('json'), id, lotId })
  return status === 'saved' ? c.json({ id }, 200) : refusedChange(c, status)
}

export const putStockCount: RouteHandler<typeof openCountRoute, Env> = async (c) => {
  const { countId: id } = c.req.valid('param')
  const { status } = await openCount({ ...c.req.valid('json'), id })
  switch (status) {
    case 'saved':
      return c.json({ id }, 200)
    case 'already-open':
      return refuse(c, 'The place is being counted already', 'placeId', 'already_open')
    case 'no-place':
      return refuse(c, 'No such place in use at the location', 'placeId', 'no_place')
    case 'taken':
      return refuse(c, 'The id is another count', null, 'taken')
  }
}

export const getStockCount: RouteHandler<typeof stockCountRoute, Env> = async (c) => {
  const count = await countById(c.req.valid('param').countId)
  if (!count) return problem(c, 404, 'No such count')
  const { closed, openedAt, ...rest } = count
  return c.json(
    { ...rest, openedAt: openedAt.toISOString(), closed: closed && { ...closed, at: closed.at.toISOString() } },
    200,
  )
}

export const putCounted: RouteHandler<typeof saveCountedRoute, Env> = async (c) => {
  const { countId, lotId } = c.req.valid('param')
  const { status } = await saveCounted({ ...c.req.valid('json'), countId, lotId })
  switch (status) {
    case 'saved':
      return c.json({ id: countId }, 200)
    case 'closed':
      return refuse(c, 'The count is closed', null, 'closed')
    case 'no-count':
      return problem(c, 404, 'No such count')
    case 'no-batch':
      return problem(c, 404, 'No such batch in the place counted')
  }
}

export const postCountClose: RouteHandler<typeof closeCountRoute, Env> = async (c) => {
  const { countId: id } = c.req.valid('param')
  const outcome = await closeCount({ ...c.req.valid('json'), id })
  switch (outcome.status) {
    case 'saved':
      return c.json({ id }, 200)
    case 'no-count':
      return problem(c, 404, 'No such count')
    case 'closed':
      return refuse(c, 'A colleague closed the count', null, 'closed')
    case 'reason-required':
      return refuse(c, 'Something differs, so a reason is required', 'reason', 'reason_required')
    case 'count-again': {
      const title = 'Batches hold less by now than their difference takes'
      return problem(c, 409, title, {
        errors: outcome.lotIds.map((lotId) => ({ path: ['lines', lotId], code: 'count_again', message: title })),
      })
    }
  }
}
