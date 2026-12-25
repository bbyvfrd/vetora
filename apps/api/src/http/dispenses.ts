import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import { can, DispensePath, NewDispense, PracticeHeaders, ProductPath, UsableLots } from '@vetora/contracts'
import { usableLots } from '../modules/inventory/index.js'
import { dispense, readPrescription } from '../modules/prescription-dispensing/index.js'
import { problem } from '../platform/problem.js'
import { practiceContext } from '../platform/request-context.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'
import { answer, prescriptionContent, visitOf } from './prescriptions.js'

/**
 * Dispensing (#45; spec #41, "Dispensing, giving and the invoice" and "Contracts and routes"; stories 41 to 53): the
 * lots a product can be taken from, and Dispense, for a receptionist, an assistant or a veterinarian. A dispense
 * carries a UUID v7 the client made, so a retry changes nothing; it takes no version, since what bounds it (the
 * quantity left, the lot's balance) is checked under lock. What the database refuses answers 409 naming its rule,
 * through the request context.
 */

export const usableLotsRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/products/{productId}/lots',
  middleware: [practiceRoute('readMedicines')],
  summary: 'The lots a product can be taken from',
  description:
    'The lots of a product with stock at this location, earliest expiry first, each with its number, its expiry date and what is on hand; where it is kept is named when the location has more than one place. An empty, expired or quarantined lot is left out.',
  request: { params: ProductPath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The lots', content: { 'application/json': { schema: UsableLots } } },
    ...refusals,
  },
})

export const dispenseRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/prescriptions/{prescriptionId}/lines/{lineId}/dispenses/{dispenseId}',
  middleware: [practiceRoute('dispense')],
  summary: "Dispense a prescription's medicine from a lot",
  description:
    "Hands over a quantity of a line's medicine from a lot, in one transaction: the dispense, the stock it takes out of the lot, and its line on the visit's draft invoice, which is created when there is none. The dispense id is a UUID v7 the client generates: the same request again changes nothing. A line may be dispensed in parts, up to its quantity. A controlled medicine is handed over by an assistant or a veterinarian.",
  request: {
    params: DispensePath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewDispense } }, required: true },
  },
  responses: {
    200: { description: 'Dispensed; the prescription as it now stands', ...prescriptionContent },
    404: { description: 'No such prescription, or no such line on it (problem details)' },
    409: {
      description:
        "Refused by a rule of the record: the prescription not issued, the line to buy at a pharmacy, more than is left of it, a lot that is expired, put aside, elsewhere or of another product, more than the lot holds, or the visit's invoice issued (problem details naming the rule); or the dispense id is another dispense's (problem details)",
    },
    ...refusals,
  },
})

export const getUsableLots: RouteHandler<typeof usableLotsRoute, Env> = async (c) =>
  c.json({ lots: await usableLots(c.req.valid('param').productId) }, 200)

const NO_LINE = 'No such prescription or line'

export const putDispense: RouteHandler<typeof dispenseRoute, Env> = async (c) => {
  const { prescriptionId, lineId, dispenseId } = c.req.valid('param')
  const visit = await visitOf(prescriptionId)
  if (!visit) return problem(c, 404, NO_LINE)
  const mayDispenseControlled = can(practiceContext().actor.roles, 'dispenseControlled')
  const outcome = await dispense({
    id: dispenseId,
    prescriptionId,
    lineId,
    ...c.req.valid('json'),
    visit,
    mayDispenseControlled,
  })
  switch (outcome.status) {
    case 'missing':
      return problem(c, 404, NO_LINE)
    case 'controlled':
      return problem(c, 403, 'Not permitted for these roles: the medicine is controlled')
    case 'taken':
      return problem(c, 409, "The dispense id is another dispense's")
    case 'invoiced':
      // The rule the database would refuse the line by: an issued invoice takes none.
      return problem(c, 409, "The visit's invoice is issued", { code: 'vetora.frozen_record' })
    case 'dispensed':
    case 'existing': {
      const prescription = await readPrescription(prescriptionId)
      return prescription ? answer(c, prescription) : problem(c, 404, NO_LINE)
    }
  }
}
