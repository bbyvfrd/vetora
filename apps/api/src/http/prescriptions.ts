import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  DoseBasis,
  DoseBasisQuery,
  LineChange,
  type NewDoseCalculation,
  NewPrescription,
  NewPrescriptionLine,
  PracticeHeaders,
  PracticePath,
  Prescription,
  PrescriptionCancel,
  PrescriptionChangeHeaders,
  PrescriptionLinePath,
  PrescriptionPath,
  Products,
  VisitPath,
  VisitPrescriptions,
  versionOfTag,
  versionTag,
} from '@vetora/contracts'
import type { Context } from 'hono'
import { doseWeight, readEncounter, renewVisitCareRelationship } from '../modules/clinical-record/index.js'
import { drugForLine, productList, speciesDoses } from '../modules/inventory/index.js'
import { speciesOf } from '../modules/patient/index.js'
import {
  addLine,
  type CancelOutcome,
  cancelPrescription,
  changeLine,
  createPrescription,
  type DoseWorking,
  issuePrescription,
  type LineOutcome,
  type PrescriptionView,
  removeLine,
  visitOfPrescription,
  visitPrescriptions,
} from '../modules/prescription-dispensing/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'

/**
 * The products and a visit's prescriptions (#43; spec #41, "Prescription behaviour" and "Contracts and routes"; stories
 * 26 to 40), each behind the request context with the action it performs: a veterinarian creates the draft with its
 * first line, adds, changes and removes lines while it is a draft, issues it and cancels it; every role but the groomer
 * reads. The draft and each line carry a UUID v7 the client made, so a retry changes nothing; every later change
 * carries the prescription's version in `If-Match` and answers 412 when it is stale. What the database refuses (the
 * issue trigger, the freeze) answers 409 naming its rule, through the request context.
 *
 * The dose calculator (#44; "The dose calculator", stories 14 to 25) reads what it starts from, and a line saved with it
 * sends the dose per kg alone: the weight, the species and the concentration are read here, never taken from the
 * browser (RX-5).
 */

/** An answer carrying the prescription as it now stands; Dispense's too (dispenses.ts). */
export const prescriptionContent = { content: { 'application/json': { schema: Prescription } } } as const

const changeRefusals = {
  404: { description: 'No such prescription, or no such line on it (problem details)' },
  409: { description: 'Refused by a rule of the record: issued or cancelled (problem details naming the rule)' },
  412: { description: 'Another change came first: the version is stale (problem details)' },
} as const

export const productsRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/products',
  middleware: [practiceRoute('readMedicines')],
  summary: 'The products',
  description:
    'The active products, each with its names in the three languages, its kind, its stock unit, its pack size and its strength.',
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The products', content: { 'application/json': { schema: Products } } },
    ...refusals,
  },
})

export const visitPrescriptionsRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/visits/{visitId}/prescriptions',
  middleware: [practiceRoute('readMedicines')],
  summary: "A visit's prescriptions",
  description:
    "The visit's prescriptions with their lines, oldest first: its draft, the issued ones, and the ones issued and then cancelled. A line removed is left out, and so is a draft cancelled with its visit.",
  request: { params: VisitPath, headers: PracticeHeaders },
  responses: {
    200: {
      description: "The visit's prescriptions",
      content: { 'application/json': { schema: VisitPrescriptions } },
    },
    ...refusals,
  },
})

export const doseBasisRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/visits/{visitId}/dose-basis',
  middleware: [practiceRoute('readMedicines')],
  summary: 'What the dose calculator starts from',
  description:
    "For one drug and the visit's patient: the newest weight of this visit, else the patient's newest; the drug's concentration; and its usual and maximum dose per kg for the species, one for each route or one for any.",
  request: { params: VisitPath, headers: PracticeHeaders, query: DoseBasisQuery },
  responses: {
    200: { description: 'What the calculator starts from', content: { 'application/json': { schema: DoseBasis } } },
    404: { description: 'No such visit, or a cancelled one; or no such active drug (problem details)' },
    ...refusals,
  },
})

export const createPrescriptionRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/prescriptions/{prescriptionId}',
  middleware: [practiceRoute('prescribe')],
  summary: "Create a visit's draft prescription",
  description:
    "Creates the visit's draft prescription with its first line, for the visit's patient, on a draft visit or a completed one. The prescription id is a UUID v7 the client generates: the same request again changes nothing.",
  request: {
    params: PrescriptionPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewPrescription } }, required: true },
  },
  responses: {
    200: { description: 'Created', ...prescriptionContent },
    404: { description: 'No such visit, or a cancelled one; or no such active drug (problem details)' },
    409: {
      description:
        "The visit already has a draft prescription, or an id is another visit's prescription, or a line written otherwise or elsewhere; or the dose cannot be worked out as asked (problem details)",
    },
    ...refusals,
  },
})

export const addPrescriptionLineRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/prescriptions/{prescriptionId}/lines/{lineId}',
  middleware: [practiceRoute('prescribe')],
  summary: 'Add a medication to a draft prescription',
  description:
    "Adds a line for a drug among the products against the prescription's version in If-Match. The line id is a UUID v7 the client generates: the same line again changes nothing.",
  request: {
    params: PrescriptionLinePath,
    headers: PrescriptionChangeHeaders,
    body: { content: { 'application/json': { schema: NewPrescriptionLine } }, required: true },
  },
  responses: {
    200: { description: 'Added', ...prescriptionContent },
    ...changeRefusals,
    404: { description: 'No such prescription, or no such active drug (problem details)' },
    409: {
      description:
        'Refused by a rule of the record: issued or cancelled (problem details naming the rule); or the line id is a line already, written otherwise or on another prescription; or the dose cannot be worked out as asked (problem details)',
    },
    ...refusals,
  },
})

export const lineDirectionsRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/prescriptions/{prescriptionId}/lines/{lineId}/directions',
  middleware: [practiceRoute('prescribe')],
  summary: "Change a draft line's directions",
  description:
    "Replaces a line's dose, route, frequency, days, quantity, note and who supplies it against the prescription's version in If-Match; its medication stays. With a dose per kg, the dose is worked out again and kept beside the calculations before it; without one, the line keeps the calculation it has.",
  request: {
    params: PrescriptionLinePath,
    headers: PrescriptionChangeHeaders,
    body: { content: { 'application/json': { schema: LineChange } }, required: true },
  },
  responses: {
    200: { description: 'Changed', ...prescriptionContent },
    ...changeRefusals,
    ...refusals,
  },
})

export const removePrescriptionLineRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/prescriptions/{prescriptionId}/lines/{lineId}/remove',
  middleware: [practiceRoute('prescribe')],
  summary: 'Remove a medication from a draft prescription',
  description:
    "Removes a line for good against the prescription's version in If-Match; it is left out of what is read.",
  request: { params: PrescriptionLinePath, headers: PrescriptionChangeHeaders },
  responses: {
    200: { description: 'Removed', ...prescriptionContent },
    ...changeRefusals,
    ...refusals,
  },
})

export const issuePrescriptionRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/prescriptions/{prescriptionId}/issue',
  middleware: [practiceRoute('prescribe')],
  summary: 'Issue a prescription',
  description:
    "Issues the prescription against its version in If-Match, in one transaction: the actor's care relationship with the patient found and extended, or created, as completing a visit does; then the prescription issued by the actor under it, which freezes it and its lines. One with no line is refused.",
  request: { params: PrescriptionPath, headers: PrescriptionChangeHeaders },
  responses: {
    200: { description: 'Issued', ...prescriptionContent },
    ...changeRefusals,
    ...refusals,
  },
})

export const cancelPrescriptionRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/prescriptions/{prescriptionId}/cancel',
  middleware: [practiceRoute('prescribe')],
  summary: 'Cancel an issued prescription',
  description: 'Withdraws an issued prescription with a reason, against its version in If-Match.',
  request: {
    params: PrescriptionPath,
    headers: PrescriptionChangeHeaders,
    body: { content: { 'application/json': { schema: PrescriptionCancel } }, required: true },
  },
  responses: {
    200: { description: 'Cancelled', ...prescriptionContent },
    ...changeRefusals,
    409: { description: 'Still a draft, or cancelled already (problem details)' },
    ...refusals,
  },
})

/** The prescription on the wire: instants as ISO strings. */
const asJson = (view: PrescriptionView) => ({
  ...view,
  issuedAt: view.issuedAt?.toISOString() ?? null,
  cancelledAt: view.cancelledAt?.toISOString() ?? null,
})

/** The answer with a prescription: its version as the entity tag, so the next change can send it back. */
export function answer(c: Context<Env>, view: PrescriptionView) {
  c.header('etag', versionTag(view.version))
  return c.json(asJson(view), 200)
}

const NO_PRODUCT = 'No such drug among the products'
const NO_DOSE = 'The dose cannot be worked out: no weight, no concentration, or units that do not match'
const DOSE_MOVED = 'The dose comes out otherwise than it was shown: the weight or the concentration has changed'

/** The answer to a change against a version: the prescription as it now stands, or why nothing changed. */
function changed(c: Context<Env>, outcome: LineOutcome | CancelOutcome) {
  switch (outcome.status) {
    case 'missing':
      return problem(c, 404, 'No such prescription or line')
    case 'stale':
      return problem(c, 412, 'The prescription changed since it was read')
    case 'no-product':
      return problem(c, 404, NO_PRODUCT)
    case 'no-dose':
      return problem(c, 409, NO_DOSE)
    case 'dose-moved':
      return problem(c, 409, DOSE_MOVED)
    case 'taken':
      return problem(c, 409, 'The line id is already a line, written otherwise or on another prescription')
    case 'not-issued':
      return problem(c, 409, 'The prescription is a draft')
    case 'existing':
    case 'changed':
      return answer(c, outcome.prescription)
  }
}

export const getProducts: RouteHandler<typeof productsRoute, Env> = async (c) =>
  c.json({ products: await productList() }, 200)

export const getVisitPrescriptions: RouteHandler<typeof visitPrescriptionsRoute, Env> = async (c) => {
  const prescriptions = await visitPrescriptions(c.req.valid('param').visitId)
  return c.json({ prescriptions: prescriptions.map(asJson) }, 200)
}

export const getDoseBasis: RouteHandler<typeof doseBasisRoute, Env> = async (c) => {
  const visit = await readEncounter(c.req.valid('param').visitId)
  if (!visit) return problem(c, 404, 'No such visit')
  const drug = await drugForLine(c.req.valid('query').productId)
  if (!drug) return problem(c, 404, NO_PRODUCT)
  const weight = await doseWeight(visit)
  const speciesId = await speciesOf(visit.patientId)
  return c.json(
    {
      weight: weight && {
        kg: weight.kg,
        occurredAt: weight.occurredAt.toISOString(),
        onThisVisit: weight.onThisVisit,
      },
      concentration: drug.concentration,
      doses: speciesId ? await speciesDoses(drug.id, speciesId) : [],
    },
    200,
  )
}

/**
 * A line as asked for, its dose per kg, when it has one, joined by what the dose is worked out from: the visit's weight
 * now and the patient's species. Undefined when the patient has no weight.
 */
async function withWorking<Line extends { calculation?: NewDoseCalculation }>(
  visit: { id: string; patientId: string } | undefined,
  { calculation, ...line }: Line,
): Promise<(Omit<Line, 'calculation'> & { calculation?: DoseWorking }) | undefined> {
  // With no visit there is no prescription either, which the change itself answers.
  if (!calculation || !visit) return line
  const weight = await doseWeight(visit)
  const speciesId = await speciesOf(visit.patientId)
  return weight && speciesId ? { ...line, calculation: { weight, speciesId, ...calculation } } : undefined
}

/** The visit a prescription is on, when it is one that can be read. */
export async function visitOf(prescriptionId: string) {
  const visitId = await visitOfPrescription(prescriptionId)
  return visitId ? readEncounter(visitId) : undefined
}

export const putPrescription: RouteHandler<typeof createPrescriptionRoute, Env> = async (c) => {
  const { visitId, line } = c.req.valid('json')
  // A cancelled visit reads as gone; the database refuses a prescription on one too (lock_parent()).
  const visit = await readEncounter(visitId)
  if (!visit) return problem(c, 404, 'No such visit')
  const worked = await withWorking(visit, line)
  if (!worked) return problem(c, 409, NO_DOSE)
  const outcome = await createPrescription({
    id: c.req.valid('param').prescriptionId,
    visitId,
    patientId: visit.patientId,
    line: worked,
  })
  switch (outcome.status) {
    case 'no-product':
      return problem(c, 404, NO_PRODUCT)
    case 'no-dose':
      return problem(c, 409, NO_DOSE)
    case 'dose-moved':
      return problem(c, 409, DOSE_MOVED)
    case 'taken':
      return problem(c, 409, 'The prescription id or the line id is already used, written otherwise or elsewhere')
    case 'visit-has-draft':
      return problem(c, 409, 'The visit already has a draft prescription')
    case 'created':
    case 'existing':
      return answer(c, outcome.prescription)
  }
}

export const putPrescriptionLine: RouteHandler<typeof addPrescriptionLineRoute, Env> = async (c) => {
  const { prescriptionId, lineId } = c.req.valid('param')
  const version = versionOfTag(c.req.valid('header')['if-match'])
  const line = await withWorking(await visitOf(prescriptionId), c.req.valid('json'))
  return line ? changed(c, await addLine(prescriptionId, version, { id: lineId, ...line })) : problem(c, 409, NO_DOSE)
}

export const putLineDirections: RouteHandler<typeof lineDirectionsRoute, Env> = async (c) => {
  const { prescriptionId, lineId } = c.req.valid('param')
  const version = versionOfTag(c.req.valid('header')['if-match'])
  const line = await withWorking(await visitOf(prescriptionId), c.req.valid('json'))
  return line ? changed(c, await changeLine(prescriptionId, version, lineId, line)) : problem(c, 409, NO_DOSE)
}

export const postRemovePrescriptionLine: RouteHandler<typeof removePrescriptionLineRoute, Env> = async (c) => {
  const { prescriptionId, lineId } = c.req.valid('param')
  return changed(c, await removeLine(prescriptionId, versionOfTag(c.req.valid('header')['if-match']), lineId))
}

export const postIssuePrescription: RouteHandler<typeof issuePrescriptionRoute, Env> = async (c) => {
  const { prescriptionId } = c.req.valid('param')
  const visitId = await visitOfPrescription(prescriptionId)
  // Renewed first, so the visit is locked before the prescription, as Cancel visit locks them; a refusal below rolls
  // the renewal back (practice-routes.md, "The answer decides the transaction").
  const relationshipId = visitId && (await renewVisitCareRelationship(visitId))
  if (!relationshipId) return changed(c, { status: 'missing' })
  const version = versionOfTag(c.req.valid('header')['if-match'])
  return changed(c, await issuePrescription(prescriptionId, version, relationshipId))
}

export const postCancelPrescription: RouteHandler<typeof cancelPrescriptionRoute, Env> = async (c) => {
  const { prescriptionId } = c.req.valid('param')
  const version = versionOfTag(c.req.valid('header')['if-match'])
  return changed(c, await cancelPrescription(prescriptionId, version, c.req.valid('json').reason))
}
