import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  AdministrationPath,
  NewAdministration,
  PracticeHeaders,
  VisitAdministrations,
  VisitPath,
} from '@vetora/contracts'
import { holdVisit } from '../modules/clinical-record/index.js'
import { give, visitAdministrations } from '../modules/prescription-dispensing/index.js'
import { problem } from '../platform/problem.js'
import { DOSE_MOVED, NO_DOSE, withWorking } from './dose-working.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'

/**
 * Given in the room (#46; spec #41, "Dispensing, giving and the invoice" and "Contracts and routes"; stories 54 to
 * 62): what was given at a visit, for every role but the groomer to read, and Give, for an assistant or a
 * veterinarian. It carries a UUID v7 the client made, so a retry changes nothing; as Dispense it takes no version. What
 * the database refuses answers 409 naming its rule, through the request context.
 */

const administrationsContent = { content: { 'application/json': { schema: VisitAdministrations } } } as const

export const visitAdministrationsRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/visits/{visitId}/administrations',
  middleware: [practiceRoute('readMedicines')],
  summary: 'What was given at a visit',
  description:
    'The medicines given and the consumables used at the visit, first to last, each with its dose and route, what left stock, its batch, who gave it and when.',
  request: { params: VisitPath, headers: PracticeHeaders },
  responses: {
    200: { description: 'What was given', ...administrationsContent },
    ...refusals,
  },
})

export const giveRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/visits/{visitId}/administrations/{administrationId}',
  middleware: [practiceRoute('give')],
  summary: 'Give a medicine at a visit, from a lot',
  description:
    "Records a drug given to the visit's patient, or a consumable used, in one transaction: what was given, the stock it takes out of the lot, and its line on the visit's draft invoice, which is created when there is none. The dose is what the patient received and the quantity what left the lot. With a dose per kg, the dose is worked out from the patient's weight and the product's concentration, and kept beside it (RX-5). The id is a UUID v7 the client generates: the same request again changes nothing. A completed visit takes one too.",
  request: {
    params: AdministrationPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewAdministration } }, required: true },
  },
  responses: {
    200: { description: 'Given; everything given at the visit', ...administrationsContent },
    404: { description: 'No such visit, or a cancelled one; or no such active drug or consumable (problem details)' },
    409: {
      description:
        "Refused by a rule of the record: a lot that is expired, put aside, elsewhere or of another product, more than the lot holds, or the visit's invoice issued (problem details naming the rule); or the id is of something else given, or the dose cannot be worked out or comes out otherwise than it was shown (problem details)",
    },
    ...refusals,
  },
})

export const getVisitAdministrations: RouteHandler<typeof visitAdministrationsRoute, Env> = async (c) =>
  c.json(await given(c.req.valid('param').visitId), 200)

export const putAdministration: RouteHandler<typeof giveRoute, Env> = async (c) => {
  const { visitId, administrationId } = c.req.valid('param')
  const visit = await holdVisit(visitId)
  if (!visit) return problem(c, 404, 'No such visit')
  const { given: asked, ...rest } = c.req.valid('json')
  const dose = asked && (await withWorking(visit, asked))
  if (dose === undefined) return problem(c, 409, NO_DOSE)
  const outcome = await give(visit, { id: administrationId, ...rest, given: dose })
  switch (outcome.status) {
    case 'no-product':
      return problem(c, 404, 'No such drug or consumable')
    case 'wrong-kind':
      return problem(c, 400, 'A drug is given with a dose and a route, a consumable with neither')
    case 'no-dose':
      return problem(c, 409, NO_DOSE)
    case 'dose-moved':
      return problem(c, 409, DOSE_MOVED)
    case 'taken':
      return problem(c, 409, 'The id is of something else given')
    case 'invoiced':
      // The rule the database would refuse the line by: an issued invoice takes none.
      return problem(c, 409, "The visit's invoice is issued", { code: 'vetora.frozen_record' })
    case 'given':
    case 'existing':
      return c.json(await given(visitId), 200)
  }
}

/** What was given at a visit, as the contract writes it. */
async function given(visitId: string): Promise<VisitAdministrations> {
  const administrations = await visitAdministrations(visitId)
  return { administrations: administrations.map((item) => ({ ...item, givenAt: item.givenAt.toISOString() })) }
}
