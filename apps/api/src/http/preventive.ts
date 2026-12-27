import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import { PatientPath, PatientPreventive, PracticeHeaders } from '@vetora/contracts'
import { speciesOf } from '../modules/patient/index.js'
import { whatWasGiven } from '../modules/prescription-dispensing/index.js'
import { dueOf, protocolsFor, recordsOf } from '../modules/preventive-care/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'

/**
 * What an animal is given on a schedule (spec #90; ADR 0017): its vaccinations, dewormings and parasite treatments with
 * what is due, and the protocols of its species. One is recorded with what is given at a visit (administrations.ts).
 */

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
  const [records, due, protocols] = await Promise.all([recordsOf(patientId), dueOf(patientId), protocolsFor(speciesId)])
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
