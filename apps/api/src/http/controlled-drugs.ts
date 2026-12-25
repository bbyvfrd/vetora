import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  ControlledDrugPath,
  ControlledDrugs,
  DrugRegister,
  PracticeHeaders,
  PracticePath,
  RegisterPeriod,
} from '@vetora/contracts'
import { clientNames } from '../modules/client/index.js'
import { visitsById } from '../modules/clinical-record/index.js'
import { controlledDrugs, drugRegister } from '../modules/inventory/index.js'
import { patientNames } from '../modules/patient/index.js'
import { dosesGiven } from '../modules/prescription-dispensing/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'

/**
 * The controlled drug register (#56; spec #54, "Contracts and routes"; stories 10 to 14), read by a manager or a
 * veterinarian: which drugs have one, and a drug's entries for a period, each with its visit. No route writes it.
 */

export const controlledDrugsRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/controlled-drugs',
  middleware: [practiceRoute('readRegister')],
  summary: 'The controlled drugs',
  description: "The practice's controlled drugs, each with the balance of its register at the request's location.",
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The controlled drugs', content: { 'application/json': { schema: ControlledDrugs } } },
    ...refusals,
  },
})

export const drugRegisterRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/controlled-drugs/{productId}/entries',
  middleware: [practiceRoute('readRegister')],
  summary: "A controlled drug's register",
  description:
    "The register's entries of a period at the request's location, both days in it and in the practice's time zone, at most 366 days: in the order of their numbers, with none missing, and the balance before and after them.",
  request: { params: ControlledDrugPath, query: RegisterPeriod, headers: PracticeHeaders },
  responses: {
    200: { description: 'The register', content: { 'application/json': { schema: DrugRegister } } },
    404: { description: 'No such controlled drug (problem details)' },
    ...refusals,
  },
})

export const getControlledDrugs: RouteHandler<typeof controlledDrugsRoute, Env> = async (c) =>
  c.json({ drugs: await controlledDrugs() }, 200)

export const getDrugRegister: RouteHandler<typeof drugRegisterRoute, Env> = async (c) => {
  const register = await drugRegister(c.req.valid('param').productId, c.req.valid('query'))
  if (!register) return problem(c, 404, 'No such controlled drug')
  const { entries, ...balances } = register
  const visits = await visitsById(entries.flatMap(({ visitId }) => visitId ?? []))
  const clients = await clientNames([...visits.values()].map(({ clientId }) => clientId))
  const patients = await patientNames(entries.flatMap(({ patientId }) => patientId ?? []))
  const doses = await dosesGiven(entries.flatMap(({ administrationId }) => administrationId ?? []))
  const visitOf = (visitId: string, patientId: string | null) => {
    const visit = visits.get(visitId)
    const client = clients.get(visit?.clientId ?? '')
    const name = patients.get(patientId ?? '')
    // The keys hold all three rows, which are never deleted (IN-6).
    if (!visit || !client || !patientId || name === undefined)
      throw new Error('a register entry names a visit, a patient or a client that is not there')
    return { id: visitId, completed: visit.completed, patient: { id: patientId, name }, client }
  }
  return c.json(
    {
      ...balances,
      entries: entries.map(({ visitId, patientId, administrationId, occurredAt, ...entry }) => ({
        ...entry,
        occurredAt: occurredAt.toISOString(),
        visit: visitId === null ? null : visitOf(visitId, patientId),
        dose: doses.get(administrationId ?? '') ?? null,
      })),
    },
    200,
  )
}
