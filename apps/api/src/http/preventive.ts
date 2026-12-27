import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  ChangeHeaders,
  can,
  NewPreventiveRecord,
  NewProtocol,
  PatientPath,
  PatientPreventive,
  PracticeHeaders,
  PracticePath,
  PreventiveRecordPath,
  ProtocolChange,
  ProtocolPath,
  Protocols,
  versionOfTag,
} from '@vetora/contracts'
import type { Context } from 'hono'
import { holdPatient, isSpecies, speciesOf } from '../modules/patient/index.js'
import { whatWasGiven } from '../modules/prescription-dispensing/index.js'
import {
  addProtocol,
  allProtocols,
  changeProtocol,
  dueOf,
  protocolsFor,
  recordElsewhere,
  recordsOf,
  takeOff,
} from '../modules/preventive-care/index.js'
import { problem } from '../platform/problem.js'
import { practiceContext } from '../platform/request-context.js'
import { dueItems } from './due.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'

/**
 * What an animal is given on a schedule (spec #90; ADR 0017): its vaccinations, dewormings and parasite treatments with
 * what is due, and the protocols of its species. One is recorded with what is given at a visit (administrations.ts).
 */

const preventiveAnswer = {
  description: 'What was given and what is due',
  content: { 'application/json': { schema: PatientPreventive } },
}

export const patientPreventiveRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/patients/{patientId}/preventive',
  middleware: [practiceRoute('readRecords')],
  summary: "A patient's vaccinations and what is due",
  description:
    'The vaccines, dewormings and parasite treatments the patient was given, the last first, each with the product, its batch, the day and when the next one is due; what is due and not finished yet; and the active protocols of its species, each with how long until the next one and the products last given under it.',
  request: { params: PatientPath, headers: PracticeHeaders },
  responses: {
    200: {
      description: 'What was given and what is due',
      content: { 'application/json': { schema: PatientPreventive } },
    },
    404: { description: 'No such patient (problem details)' },
    ...refusals,
  },
})

/** What an animal was given on a schedule and is due for, as the contract writes it. */
async function preventiveBody(patientId: string, speciesId: string): Promise<PatientPreventive> {
  const [records, due, protocols] = await Promise.all([
    recordsOf(patientId),
    dueOf(patientId).then(dueItems),
    protocolsFor(speciesId),
  ])
  const medicines = await whatWasGiven(records.flatMap(({ given }) => given?.administrationId ?? []))
  return {
    records: records.map(({ given, elsewhere, ...record }) => {
      if (!given) return { ...record, source: { at: 'elsewhere', ...elsewhere } }
      const medicine = medicines.get(given.administrationId)
      if (!medicine) throw new Error('a record names something that was not given')
      return { ...record, source: { at: 'visit', ...given, ...medicine } }
    }),
    due,
    protocols,
  }
}

export const getPatientPreventive: RouteHandler<typeof patientPreventiveRoute, Env> = async (c) => {
  const { patientId } = c.req.valid('param')
  const speciesId = await speciesOf(patientId)
  if (!speciesId) return problem(c, 404, 'No such patient')
  return c.json(await preventiveBody(patientId, speciesId), 200)
}

export const recordElsewhereRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/patients/{patientId}/preventive/{recordId}',
  middleware: [practiceRoute('keepDueList')],
  summary: 'Write down what a patient was given elsewhere',
  description:
    'Records a vaccine, a deworming or a parasite treatment given at another clinic or by the owner, as the passport has it. The latest one given under a protocol says what is due: an older one changes nothing. The id is a UUID v7 the client generates: the same request again changes nothing.',
  request: {
    params: PreventiveRecordPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewPreventiveRecord } }, required: true },
  },
  responses: {
    200: preventiveAnswer,
    404: { description: 'No such patient, or protocol of the species (problem details)' },
    409: { description: 'The id is another record (problem details)' },
    ...refusals,
  },
})

const invalidDay = (c: Context<Env>, code: 'future' | 'before_birth', message: string) =>
  problem(c, 400, 'Validation failed', { errors: [{ path: ['givenOn'], code, message }] })

export const putElsewhere: RouteHandler<typeof recordElsewhereRoute, Env> = async (c) => {
  const { patientId, recordId: id } = c.req.valid('param')
  const patient = await holdPatient(patientId)
  if (!patient) return problem(c, 404, 'No such patient')
  switch (await recordElsewhere(patient, { id, ...c.req.valid('json') })) {
    case 'no-protocol':
      return problem(c, 404, 'No such protocol for the species')
    case 'taken':
      return problem(c, 409, 'The id is another record')
    case 'in-future':
      return invalidDay(c, 'future', 'Not after today')
    case 'before-birth':
      return invalidDay(c, 'before_birth', 'Not before the date of birth')
    case 'recorded':
    case 'existing':
      return c.json(await preventiveBody(patientId, patient.speciesId), 200)
  }
}

export const takeOffRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/patients/{patientId}/preventive/{recordId}/remove',
  middleware: [practiceRoute('keepDueList')],
  summary: 'Take off a record written by mistake',
  description:
    'What the record had made due is due no more, and the one before it counts again. What was given at a visit stays given and charged, and its record is taken off by whoever may give. Taking it off twice changes nothing.',
  request: { params: PreventiveRecordPath, headers: PracticeHeaders },
  responses: {
    200: preventiveAnswer,
    404: { description: 'No such record of the patient (problem details)' },
    ...refusals,
  },
})

export const postTakeOff: RouteHandler<typeof takeOffRoute, Env> = async (c) => {
  const { patientId, recordId } = c.req.valid('param')
  const patient = await holdPatient(patientId)
  if (!patient) return problem(c, 404, 'No such patient')
  switch (await takeOff(patientId, recordId, { mayTakeOffGiven: can(practiceContext().actor.roles, 'give') })) {
    case 'missing':
      return problem(c, 404, 'No such record of this patient')
    case 'not-permitted':
      return problem(c, 403, 'Not permitted for these roles: it was given at a visit')
    case 'removed':
      return c.json(await preventiveBody(patientId, patient.speciesId), 200)
  }
}

const protocolsAnswer = { description: 'The protocols', content: { 'application/json': { schema: Protocols } } }

export const protocolsRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/preventive/protocols',
  middleware: [practiceRoute('keepProtocols')],
  summary: "The clinic's protocols",
  description: 'How long until the next vaccination, deworming or parasite treatment of each species (PT-3).',
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: { 200: protocolsAnswer, ...refusals },
})

export const addProtocolRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/preventive/protocols/{protocolId}',
  middleware: [practiceRoute('keepProtocols')],
  summary: 'Add a protocol',
  description:
    'Adds a protocol for a species. The id is a UUID v7 the client generates: the same request again changes nothing.',
  request: {
    params: ProtocolPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewProtocol } }, required: true },
  },
  responses: {
    200: protocolsAnswer,
    404: { description: 'No such species (problem details)' },
    409: { description: 'The id is another protocol (problem details)' },
    ...refusals,
  },
})

export const changeProtocolRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/preventive/protocols/{protocolId}/entry',
  middleware: [practiceRoute('keepProtocols')],
  summary: 'Change a protocol',
  description:
    'Writes the protocol as it should stand, against the version in If-Match, for what is given from now on: the dates already recorded stay. One no longer used is not offered any more.',
  request: {
    params: ProtocolPath,
    headers: ChangeHeaders,
    body: { content: { 'application/json': { schema: ProtocolChange } }, required: true },
  },
  responses: {
    200: protocolsAnswer,
    404: { description: 'No such protocol (problem details)' },
    412: { description: 'The protocol changed since it was read (problem details)' },
    ...refusals,
  },
})

export const getProtocols: RouteHandler<typeof protocolsRoute, Env> = async (c) =>
  c.json({ protocols: await allProtocols() }, 200)

export const putProtocol: RouteHandler<typeof addProtocolRoute, Env> = async (c) => {
  const input = c.req.valid('json')
  if (!(await isSpecies(input.speciesId))) return problem(c, 404, 'No such species')
  if ((await addProtocol({ id: c.req.valid('param').protocolId, ...input })) === 'taken') {
    return problem(c, 409, 'The id is another protocol')
  }
  return c.json({ protocols: await allProtocols() }, 200)
}

export const putProtocolEntry: RouteHandler<typeof changeProtocolRoute, Env> = async (c) => {
  const against = { id: c.req.valid('param').protocolId, version: versionOfTag(c.req.valid('header')['if-match']) }
  switch (await changeProtocol(against, c.req.valid('json'))) {
    case 'missing':
      return problem(c, 404, 'No such protocol')
    case 'stale':
      return problem(c, 412, 'The protocol changed since it was read')
    case 'changed':
      return c.json({ protocols: await allProtocols() }, 200)
  }
}
