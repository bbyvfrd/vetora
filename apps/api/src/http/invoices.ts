import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  type Discount,
  DiscountChange,
  Invoice,
  InvoiceChangeHeaders,
  InvoiceClient,
  InvoiceCorrection,
  InvoiceLinePath,
  InvoicePath,
  LineQuantity,
  NewInvoice,
  NewLine,
  PracticeHeaders,
  PracticePath,
  Services,
  VisitInvoice,
  VisitPath,
  versionOfTag,
  versionTag,
} from '@vetora/contracts'
import type { Context } from 'hono'
import {
  addLine,
  correctInvoice,
  createInvoice,
  type GivenDiscount,
  type InvoiceChange,
  type InvoiceView,
  type IssueRefusal,
  invoiceById,
  issueInvoice,
  type LineOutcome,
  type NotOffered,
  removeLine,
  setClient,
  setInvoiceDiscount,
  setLineDiscount,
  setQuantity,
  visitInvoice,
} from '../modules/billing/index.js'
import { clientExists } from '../modules/client/index.js'
import { holdVisit, readEncounter } from '../modules/clinical-record/index.js'
import { priceList } from '../modules/inventory/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'

/**
 * The price list and a visit's invoice (#25; spec #18, "Visit and money behaviour": the invoice; stories 56 to 61),
 * each behind the request context with the action it performs: whoever invoices (a receptionist, an assistant, a vet,
 * the manager) searches the price list, creates the draft with its first line, adds, changes and removes lines while
 * it is a draft, and issues it; every role but the groomer reads the visit's invoice. A sale over the counter is one with
 * no visit (#76; `sales.ts` has what only a sale has). The draft carries its UUID v7 and
 * each line its own, so a retry changes nothing; every later change carries the invoice's version in `If-Match` and
 * answers 412 when it is stale. What the database refuses (the freeze of an issued invoice, the charge at commit)
 * answers 409 naming its rule, through the request context.
 */

/** An answer carrying the invoice as it now stands; Take payment's too (payments.ts). */
export const invoiceContent = { content: { 'application/json': { schema: Invoice } } } as const

const changeRefusals = {
  404: { description: 'No such invoice, a discarded one, or no such line on it (problem details)' },
  409: {
    description: 'Refused by a rule of the record: issued, or issued without a line (problem details naming the rule)',
  },
  412: { description: 'Another change came first: the version is stale (problem details)' },
} as const

export const servicesRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/services',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: 'The price list',
  description: 'The active services, each with its names in the three languages, its category and its price now.',
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The price list', content: { 'application/json': { schema: Services } } },
    ...refusals,
  },
})

export const visitInvoiceRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/visits/{visitId}/invoice',
  middleware: [practiceRoute('readRecords')],
  summary: "A visit's invoice",
  description:
    "The visit's invoice, draft or issued, with its lines, Total, Paid and the remainder; null before its first line.",
  request: { params: VisitPath, headers: PracticeHeaders },
  responses: {
    200: { description: "The visit's invoice", content: { 'application/json': { schema: VisitInvoice } } },
    ...refusals,
  },
})

export const createInvoiceRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/invoices/{invoiceId}',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: "Create a visit's or a sale's draft invoice",
  description:
    "Creates the draft invoice of a sale over the counter, with no visit and for a client or nobody, with its first product, or the visit's draft invoice with its first line, at the request's location: the names and price of what it charges for snapshotted, the visit, patient and client stored as given once the API has checked they are the visit's. The invoice id is a UUID v7 the client generates: the same request again changes nothing.",
  request: {
    params: InvoicePath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewInvoice } }, required: true },
  },
  responses: {
    200: { description: 'Created', ...invoiceContent },
    404: {
      description:
        'No such visit, or a cancelled one; no such client; or no such active service or product (problem details)',
    },
    409: {
      description:
        "The patient or client is not the visit's, the visit already has an invoice, an id is another invoice's or line's, or the product is dispensed under a prescription (problem details)",
    },
    ...refusals,
  },
})

export const addLineRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/invoices/{invoiceId}/lines/{lineId}',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: 'Add a service or a product to a draft invoice',
  description:
    "Adds a line for a service of the price list, or for a product sold without a prescription, whose stock leaves when the invoice is issued, against the invoice's version in If-Match, its names and price snapshotted. The line id is a UUID v7 the client generates: the same line again changes nothing.",
  request: {
    params: InvoiceLinePath,
    headers: InvoiceChangeHeaders,
    body: { content: { 'application/json': { schema: NewLine } }, required: true },
  },
  responses: {
    200: { description: 'Added', ...invoiceContent },
    ...changeRefusals,
    404: {
      description: 'No such invoice, a discarded one, or no such active service or product (problem details)',
    },
    409: {
      description:
        "The invoice is issued, the line id is another invoice's, or the product is dispensed under a prescription (problem details)",
    },
    ...refusals,
  },
})

export const quantityRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/invoices/{invoiceId}/lines/{lineId}/quantity',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: "Change a draft line's quantity",
  description:
    "Sets the line's quantity against the invoice's version in If-Match; its total follows from its unit price.",
  request: {
    params: InvoiceLinePath,
    headers: InvoiceChangeHeaders,
    body: { content: { 'application/json': { schema: LineQuantity } }, required: true },
  },
  responses: {
    200: { description: 'Changed', ...invoiceContent },
    ...changeRefusals,
    ...refusals,
  },
})

const discountBody = { content: { 'application/json': { schema: DiscountChange } }, required: true } as const

export const lineDiscountRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/invoices/{invoiceId}/lines/{lineId}/discount',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: 'Give a draft line a discount',
  description:
    "Sets the line's discount, a percentage or an amount with its reason, or takes it away with null, against the invoice's version in If-Match. An amount above what the line comes to is held to it. Refused while the whole invoice has a discount.",
  request: { params: InvoiceLinePath, headers: InvoiceChangeHeaders, body: discountBody },
  responses: {
    200: { description: 'Changed', ...invoiceContent },
    ...changeRefusals,
    ...refusals,
  },
})

export const invoiceDiscountRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/invoices/{invoiceId}/discount',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: 'Give a draft invoice a discount',
  description:
    "Sets the discount on the whole invoice, a percentage or an amount with its reason, or takes it away with null, against the invoice's version in If-Match. It replaces any discount on a line, is split over the lines, and is worked out again when a line changes.",
  request: { params: InvoicePath, headers: InvoiceChangeHeaders, body: discountBody },
  responses: {
    200: { description: 'Changed', ...invoiceContent },
    ...changeRefusals,
    ...refusals,
  },
})

export const removeLineRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/invoices/{invoiceId}/lines/{lineId}/remove',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: 'Remove a line from a draft invoice',
  description: "Removes a mistaken line against the invoice's version in If-Match; it is left out of every total.",
  request: { params: InvoiceLinePath, headers: InvoiceChangeHeaders },
  responses: {
    200: { description: 'Removed', ...invoiceContent },
    ...changeRefusals,
    ...refusals,
  },
})

export const issueRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/invoices/{invoiceId}/issue',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: 'Issue an invoice',
  description:
    "Issues the invoice against its version in If-Match, in one transaction: the next number, gapless per practice, and the client's charge equal to its lines' total, which becomes their Balance due; and the stock of what it sells, the first to expire first. An invoice with no line is refused, and one with no client while anything is left to pay.",
  request: { params: InvoicePath, headers: InvoiceChangeHeaders },
  responses: {
    200: { description: 'Issued', ...invoiceContent },
    ...changeRefusals,
    409: {
      description:
        'There is not enough of what it sells (problem details naming its lines in `errors`), nobody is named to owe or be owed the rest, or a rule of the record refused it (problem details naming the rule)',
    },
    ...refusals,
  },
})

export const clientRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/invoices/{invoiceId}/client',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: 'Name who a sale is to',
  description:
    "Names the client a sale's draft is for, or nobody, against the invoice's version in If-Match. A visit's invoice is its owner's, and one that corrects another keeps its client.",
  request: {
    params: InvoicePath,
    headers: InvoiceChangeHeaders,
    body: { content: { 'application/json': { schema: InvoiceClient } }, required: true },
  },
  responses: {
    200: { description: 'Changed', ...invoiceContent },
    ...changeRefusals,
    404: { description: 'No such invoice, a discarded one, or no such client (problem details)' },
    409: {
      description:
        "The invoice is issued, it is a visit's, or it corrects another client's or nobody's (problem details)",
    },
    ...refusals,
  },
})

export const invoiceRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/invoices/{invoiceId}',
  middleware: [practiceRoute('readRecords')],
  summary: 'An invoice',
  description:
    'An invoice by its id, a void one as it was issued and a cancelled draft as it was left, with its lines, its totals and what it replaced.',
  request: { params: InvoicePath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The invoice', ...invoiceContent },
    404: { description: 'No such invoice (problem details)' },
    ...refusals,
  },
})

export const getInvoice: RouteHandler<typeof invoiceRoute, Env> = async (c) => {
  const view = await invoiceById(c.req.valid('param').invoiceId)
  return view ? answer(c, view) : problem(c, 404, 'No such invoice')
}

export const correctRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/invoices/{invoiceId}/correct',
  middleware: [practiceRoute('invoiceAndTakePayment')],
  summary: 'Correct an issued invoice',
  description:
    "Voids the issued invoice against its version in If-Match, with why, and opens a draft in its place with the same lines and discounts, in one transaction: the client's charge is reversed and what was paid of the invoice is theirs again, which settles the draft once it is issued. The void invoice stays as it was issued. The draft's id is a UUID v7 the client generates: the same request again changes nothing.",
  request: {
    params: InvoicePath,
    headers: InvoiceChangeHeaders,
    body: { content: { 'application/json': { schema: InvoiceCorrection } }, required: true },
  },
  responses: {
    200: { description: 'Corrected: the draft in its place', ...invoiceContent },
    404: { description: 'No such invoice, or a discarded one (problem details)' },
    409: { description: "The invoice is a draft, which is edited instead, or the draft's id is another invoice" },
    412: { description: 'Another change came first: the version is stale (problem details)' },
    ...refusals,
  },
})

export const postCorrect: RouteHandler<typeof correctRoute, Env> = async (c) => {
  const { invoiceId } = c.req.valid('param')
  // The visit before its invoice, as Cancel visit and the medicines take them.
  const corrected = await invoiceById(invoiceId)
  if (corrected?.visitId) await holdVisit(corrected.visitId)
  const outcome = await correctInvoice({
    invoiceId,
    version: versionOfTag(c.req.valid('header')['if-match']),
    ...c.req.valid('json'),
  })
  switch (outcome.status) {
    case 'missing':
      return problem(c, 404, 'No such invoice')
    case 'stale':
      return problem(c, 412, 'The invoice changed since it was read')
    case 'draft':
      return problem(c, 409, 'The invoice is a draft')
    case 'taken':
      return problem(c, 409, "The new invoice's id is another invoice")
    case 'corrected':
      return answer(c, outcome.invoice)
  }
}

const discountAsJson = (given: GivenDiscount | null) => given && { ...given, amountMinor: Number(given.amountMinor) }

/** The invoice on the wire: instants as ISO strings, money as whole minor units (IN-4). */
export const invoiceAsJson = ({ locationId: _location, ...view }: InvoiceView) => ({
  ...view,
  issuedAt: view.issuedAt?.toISOString() ?? null,
  lines: view.lines.map((line) => ({
    ...line,
    unitPriceMinor: Number(line.unitPriceMinor),
    grossMinor: Number(line.grossMinor),
    discount: discountAsJson(line.discount),
    totalMinor: Number(line.totalMinor),
  })),
  subtotalMinor: Number(view.subtotalMinor),
  discount: discountAsJson(view.discount),
  totalMinor: Number(view.totalMinor),
  paidMinor: Number(view.paidMinor),
  remainderMinor: Number(view.remainderMinor),
})

/** The answer with an invoice: its version as the entity tag, so the next change can send it back. */
export function answer(c: Context<Env>, view: InvoiceView) {
  c.header('etag', versionTag(view.version))
  return c.json(invoiceAsJson(view), 200)
}

/** The answer to a change against a version: the invoice, 412 when it was stale, 404 when there is none. */
function changed(c: Context<Env>, outcome: InvoiceChange) {
  switch (outcome.status) {
    case 'missing':
      return problem(c, 404, 'No such invoice or line')
    case 'stale':
      return problem(c, 412, 'The invoice changed since it was read')
    case 'changed':
      return answer(c, outcome.invoice)
  }
}

export const getServices: RouteHandler<typeof servicesRoute, Env> = async (c) => {
  const services = await priceList()
  return c.json({ services: services.map((item) => ({ ...item, priceMinor: Number(item.priceMinor) })) }, 200)
}

export const getVisitInvoice: RouteHandler<typeof visitInvoiceRoute, Env> = async (c) => {
  const view = await visitInvoice(c.req.valid('param').visitId)
  if (view) c.header('etag', versionTag(view.version))
  return c.json({ invoice: view ? invoiceAsJson(view) : null }, 200)
}

export const putInvoice: RouteHandler<typeof createInvoiceRoute, Env> = async (c) => {
  const { invoiceId } = c.req.valid('param')
  const body = c.req.valid('json')
  if (body.visitId !== null) {
    const visit = await readEncounter(body.visitId)
    if (!visit) return problem(c, 404, 'No such visit')
    if (visit.patientId !== body.patientId || visit.clientId !== body.clientId) {
      return problem(c, 409, "The patient or client is not the visit's")
    }
  } else if (body.clientId !== null && !(await clientExists(body.clientId))) {
    return problem(c, 404, NO_CLIENT)
  }
  const outcome = await createInvoice({ id: invoiceId, patientId: null, ...body })
  switch (outcome.status) {
    case 'no-service':
    case 'no-product':
    case 'needs-prescription':
      return notOffered(c, outcome)
    case 'taken':
      return problem(c, 409, "The invoice id is another visit's invoice, or the line id another invoice's line")
    case 'visit-invoiced':
      return problem(c, 409, 'The visit already has an invoice')
    case 'created':
    case 'existing':
      return answer(c, outcome.invoice)
  }
}

const NO_CLIENT = 'No such client'

/** Why a line was not added: what it asks for is not on offer. */
function notOffered(c: Context<Env>, { status }: NotOffered) {
  if (status === 'needs-prescription')
    // The rule the database would refuse the sale by.
    return problem(c, 409, 'The product is dispensed under a prescription', { code: 'vetora.needs_prescription' })
  return problem(c, 404, status === 'no-product' ? 'No such product in use' : 'No such service on the price list')
}

/** The answer to a line added: as a change, or the invoice as it stands for a retry. */
function lineAnswer(c: Context<Env>, outcome: LineOutcome) {
  switch (outcome.status) {
    case 'no-service':
    case 'no-product':
    case 'needs-prescription':
      return notOffered(c, outcome)
    case 'taken':
      return problem(c, 409, "The line id is another invoice's line")
    case 'existing':
      return answer(c, outcome.invoice)
    default:
      return changed(c, outcome)
  }
}

export const putLine: RouteHandler<typeof addLineRoute, Env> = async (c) => {
  const { invoiceId, lineId } = c.req.valid('param')
  const version = versionOfTag(c.req.valid('header')['if-match'])
  return lineAnswer(c, await addLine(invoiceId, version, { id: lineId, ...c.req.valid('json') }))
}

export const putQuantity: RouteHandler<typeof quantityRoute, Env> = async (c) => {
  const { invoiceId, lineId } = c.req.valid('param')
  const version = versionOfTag(c.req.valid('header')['if-match'])
  return changed(c, await setQuantity(invoiceId, version, lineId, c.req.valid('json').quantity))
}

/** A discount off the wire: its amount as the bigint money is kept in. */
const discountGiven = (given: Discount | null) =>
  given?.type === 'amount' ? { ...given, amountMinor: BigInt(given.amountMinor) } : given

export const putLineDiscount: RouteHandler<typeof lineDiscountRoute, Env> = async (c) => {
  const { invoiceId, lineId } = c.req.valid('param')
  const version = versionOfTag(c.req.valid('header')['if-match'])
  const outcome = await setLineDiscount(invoiceId, version, lineId, discountGiven(c.req.valid('json').discount))
  if (outcome.status === 'whole-discounted') return problem(c, 409, 'The whole invoice has a discount')
  return changed(c, outcome)
}

export const putInvoiceDiscount: RouteHandler<typeof invoiceDiscountRoute, Env> = async (c) => {
  const version = versionOfTag(c.req.valid('header')['if-match'])
  const discount = discountGiven(c.req.valid('json').discount)
  return changed(c, await setInvoiceDiscount(c.req.valid('param').invoiceId, version, discount))
}

export const postRemoveLine: RouteHandler<typeof removeLineRoute, Env> = async (c) => {
  const { invoiceId, lineId } = c.req.valid('param')
  return changed(c, await removeLine(invoiceId, versionOfTag(c.req.valid('header')['if-match']), lineId))
}

/** Why an invoice was not issued, by Issue invoice or by Take payment. */
export function issueRefused(c: Context<Env>, refused: IssueRefusal) {
  switch (refused.status) {
    case 'short':
      return problem(c, 409, 'There is not enough in stock', {
        errors: refused.lineIds.map((id) => ({
          path: ['lines', id],
          code: 'more_than_on_hand',
          message: 'Sell no more than there is',
        })),
      })
    case 'unpaid':
      return problem(c, 409, 'Nobody is named to owe the rest: take the payment', {
        errors: [{ path: ['clientId'], code: 'unpaid', message: 'Name a client, or take the payment' }],
      })
    case 'overpaid':
      return problem(c, 409, 'More was paid than it comes to, and nobody is named to keep it', {
        errors: [{ path: ['clientId'], code: 'overpaid', message: 'Refund what is above the total' }],
      })
  }
}

export const postIssue: RouteHandler<typeof issueRoute, Env> = async (c) => {
  const { invoiceId } = c.req.valid('param')
  const outcome = await issueInvoice(invoiceId, versionOfTag(c.req.valid('header')['if-match']))
  switch (outcome.status) {
    case 'short':
    case 'unpaid':
    case 'overpaid':
      return issueRefused(c, outcome)
    default:
      return changed(c, outcome)
  }
}

export const putClient: RouteHandler<typeof clientRoute, Env> = async (c) => {
  const version = versionOfTag(c.req.valid('header')['if-match'])
  const outcome = await setClient(c.req.valid('param').invoiceId, version, c.req.valid('json').clientId)
  switch (outcome.status) {
    case 'no-client':
      return problem(c, 404, NO_CLIENT)
    case 'fixed':
      return problem(c, 409, "The invoice is a visit's, or corrects another: its client stays")
    default:
      return changed(c, outcome)
  }
}
