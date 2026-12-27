import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  AdministrationPath,
  NewAdministration,
  PracticeHeaders,
  ScheduledGiving,
  VisitAdministrations,
  VisitPath,
} from '@vetora/contracts'
import type { Context } from 'hono'
import { holdVisit } from '../modules/clinical-record/index.js'
import { holdPatient } from '../modules/patient/index.js'
import { drugGiven, give, visitAdministrations } from '../modules/prescription-dispensing/index.js'
import { type RecordRefusal, recordGiving, schedulesOf } from '../modules/preventive-care/index.js'
import { readPracticeToday } from '../platform/practice-day.js'
import { problem } from '../platform/problem.js'
import { DOSE_MOVED, NO_DOSE, withWorking } from './dose-working.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'

/**
 * Given in the room (#46; spec #41, "Dispensing, giving and the invoice" and "Contracts and routes"; stories 54 to
 * 62): what was given at a visit, for every role but the groomer to read, and Give, for an assistant or a
 * veterinarian. It carries a UUID v7 the client made, so a retry changes nothing; as Dispense it takes no version. What
 * the database refuses answers 409 naming its rule, through the request context. A vaccine, a deworming or a parasite
 * treatment is recorded with it, and when the next one is due (#91; ADR 0017).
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
    "Records a drug given to the visit's patient, or a consumable used, in one transaction: what was given, the stock it takes out of the lot, and its line on the visit's draft invoice, which is created when there is none. The dose is what the patient received and the quantity what left the lot. With a dose per kg, the dose is worked out from the patient's weight and the product's concentration, and kept beside it (RX-5). With `schedule`, what was given is recorded under a protocol of the patient's species with when the next one is due (PT-3). The id is a UUID v7 the client generates: the same request again changes nothing. A completed visit takes one too.",
  request: {
    params: AdministrationPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewAdministration } }, required: true },
  },
  responses: {
    200: { description: 'Given; everything given at the visit', ...administrationsContent },
    404: {
      description:
        'No such visit, or a cancelled one; or no such active drug or consumable, or protocol of the species (problem details)',
    },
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
  const { given: asked, schedule, ...rest } = c.req.valid('json')
  if (schedule && !asked) return problem(c, 400, 'Only a drug is given on a schedule')
  // Held before the invoice and the lot are: what is due is worked out from all that the patient was given.
  const patient = schedule && (await holdPatient(visit.patientId))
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
    case 'existing':
      return (await isRecordedAs(administrationId, schedule))
        ? c.json(await given(visitId), 200)
        : problem(c, 409, 'The id is of something else given')
    case 'given': {
      const giving = { administrationId, givenOn: await readPracticeToday(), encounterId: visitId }
      const refusal =
        schedule && patient && (await recordGiving({ ...giving, productId: rest.productId, patient }, schedule))
      return refusal ? recordProblem(c, refusal) : c.json(await given(visitId), 200)
    }
  }
}

/** Why something given was not recorded under a protocol; the answer takes back what was given with it. */
const recordProblem = (c: Context<Env>, refusal: RecordRefusal) =>
  refusal === 'no-protocol'
    ? problem(c, 404, 'No such protocol for the species')
    : problem(c, 400, 'Validation failed', {
        errors: [{ path: ['schedule', 'nextDueOn'], code: 'too_soon', message: 'After the day it was given' }],
      })

/** Whether something given stands recorded as is asked now, which a retry finds; nothing asked and nothing recorded is. */
async function isRecordedAs(administrationId: string, schedule: ScheduledGiving | undefined): Promise<boolean> {
  const recorded = (await schedulesOf([administrationId])).get(administrationId)
  return recorded?.protocol.id === schedule?.protocolId && recorded?.nextDueOn === schedule?.nextDueOn
}

export const scheduleGivenRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/visits/{visitId}/administrations/{administrationId}/schedule',
  middleware: [practiceRoute('give')],
  summary: 'Record something given before under a protocol',
  description:
    'For a drug given at the visit with nobody saying that it was a vaccine, a deworming or a parasite treatment, or whose record was taken off as wrong: records it as of the day it was given, with when the next one is due (PT-3). The same request again changes nothing.',
  request: {
    params: AdministrationPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: ScheduledGiving } }, required: true },
  },
  responses: {
    200: { description: 'Recorded; everything given at the visit', ...administrationsContent },
    404: { description: 'No such visit, or drug given at it, or protocol of the species (problem details)' },
    409: { description: 'It is recorded otherwise already (problem details)' },
    ...refusals,
  },
})

export const putSchedule: RouteHandler<typeof scheduleGivenRoute, Env> = async (c) => {
  const { visitId, administrationId } = c.req.valid('param')
  const schedule = c.req.valid('json')
  const visit = await holdVisit(visitId)
  if (!visit) return problem(c, 404, 'No such visit')
  const patient = await holdPatient(visit.patientId)
  const drug = await drugGiven(visitId, administrationId)
  if (!patient || !drug) return problem(c, 404, 'No such drug given at this visit')
  if ((await schedulesOf([administrationId])).size > 0) {
    return (await isRecordedAs(administrationId, schedule))
      ? c.json(await given(visitId), 200)
      : problem(c, 409, 'It is recorded otherwise already')
  }
  const refusal = await recordGiving({ administrationId, encounterId: visitId, ...drug, patient }, schedule)
  return refusal ? recordProblem(c, refusal) : c.json(await given(visitId), 200)
}

/** What was given at a visit, as the contract writes it. */
async function given(visitId: string): Promise<VisitAdministrations> {
  const administrations = await visitAdministrations(visitId)
  const schedules = await schedulesOf(administrations.map(({ id }) => id))
  return {
    administrations: administrations.map((item) => ({
      ...item,
      schedule: schedules.get(item.id) ?? null,
      givenAt: item.givenAt.toISOString(),
    })),
  }
}
