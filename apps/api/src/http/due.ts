import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  ChangeHeaders,
  type DueItem,
  DueItemPath,
  DueList,
  DueMark,
  DueMarked,
  DueQuery,
  PracticeHeaders,
  PracticePath,
  RecheckChange,
  VisitPath,
  VisitRecheck,
  versionOfTag,
  versionTag,
} from '@vetora/contracts'
import { clientCards } from '../modules/client/index.js'
import { holdVisit, standingVisit } from '../modules/clinical-record/index.js'
import { holdPatient, isAlive, patientsById } from '../modules/patient/index.js'
import {
  askRecheck,
  dueBetween,
  endRecheck,
  markDue,
  type OpenItem,
  openItem,
  recheckOf,
  standingOf,
} from '../modules/preventive-care/index.js'
import { appointmentStates } from '../modules/scheduling/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'
import { deceasedProblem } from './registration.js'

/**
 * The due list (spec #90, stories 7 to 10; ADR 0017; #93): what the practice's animals are due for, with whom to call,
 * what somebody said of each, and the rechecks visits ask for. An item is booked with its appointment
 * (appointments.ts), and stands as the appointment does.
 */

/** Open items as the contract writes them, each standing as its appointment does; one that is done by that is left out. */
export async function dueItems(rows: readonly OpenItem[]): Promise<DueItem[]> {
  const states = await appointmentStates(rows.flatMap(({ appointmentId }) => appointmentId ?? []))
  return rows.flatMap((row) => {
    const appointment = row.appointmentId ? states.get(row.appointmentId) : undefined
    const status = standingOf(row, appointment?.status)
    if (status === 'done') return []
    const { id, version, protocol, recheck, dueOn, handled } = row
    return {
      id,
      version,
      protocol,
      recheck,
      dueOn,
      status,
      handled: handled && { ...handled, at: handled.at.toISOString() },
      appointment:
        status === 'booked' && row.appointmentId && appointment
          ? { id: row.appointmentId, startsAt: appointment.startsAt.toISOString() }
          : null,
    }
  })
}

export const dueListRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/due',
  middleware: [practiceRoute('keepDueList')],
  summary: 'What is due',
  description:
    'What the living patients are due for from one day to another and nobody has finished, the first due first: vaccinations, dewormings, parasite treatments and rechecks, each with the owner as of today and their phone, and what was last done about it. One whose appointment was cancelled, missed, or is over without it is due again.',
  request: { params: PracticePath, headers: PracticeHeaders, query: DueQuery },
  responses: { 200: { description: 'What is due', content: { 'application/json': { schema: DueList } } }, ...refusals },
})

export const getDueList: RouteHandler<typeof dueListRoute, Env> = async (c) => {
  const { from, until } = c.req.valid('query')
  const rows = await dueBetween(from, until)
  const [items, found] = await Promise.all([
    dueItems(rows),
    patientsById([...new Set(rows.map((row) => row.patientId))]),
  ])
  const patients = new Map(found.map((patient) => [patient.id, patient]))
  const clients = await clientCards(found.flatMap(({ ownerId }) => ownerId ?? []))
  const patientOf = new Map(rows.map((row) => [row.id, patients.get(row.patientId)]))
  return c.json(
    {
      items: items.flatMap((item) => {
        const patient = patientOf.get(item.id)
        const client = patient?.ownerId && clients.get(patient.ownerId)
        if (!client || patient.lifeStatus !== 'alive') return []
        return { ...item, patient: { id: patient.id, name: patient.name, species: patient.species }, client }
      }),
    },
    200,
  )
}

export const markDueRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/due/{dueItemId}',
  middleware: [practiceRoute('keepDueList')],
  summary: 'Say what became of something due',
  description:
    'The client was contacted, declined, or it is done, with a note, as the person says now, against the version in If-Match. Declined or done, it leaves the list.',
  request: {
    params: DueItemPath,
    headers: ChangeHeaders,
    body: { content: { 'application/json': { schema: DueMark } }, required: true },
  },
  responses: {
    200: { description: 'Its version', content: { 'application/json': { schema: DueMarked } } },
    404: { description: 'No such item, or it is finished (problem details)' },
    409: { description: 'It is booked: the appointment is cancelled first (problem details)' },
    412: { description: 'The item changed since it was read (problem details)' },
    ...refusals,
  },
})

export const putDueMark: RouteHandler<typeof markDueRoute, Env> = async (c) => {
  const { dueItemId: id } = c.req.valid('param')
  const row = await openItem(id)
  const [item] = row ? await dueItems([row]) : []
  if (!item) return problem(c, 404, 'Nothing is due under this id')
  if (item.status === 'booked') return problem(c, 409, 'An appointment is booked for it')
  const version = await markDue({ id, version: versionOfTag(c.req.valid('header')['if-match']) }, c.req.valid('json'))
  if (version === 'stale') return problem(c, 412, 'It changed since it was read')
  c.header('etag', versionTag(version))
  return c.json({ id, version }, 200)
}

const recheckAnswer = {
  description: 'The recheck, until it is done',
  content: { 'application/json': { schema: VisitRecheck } },
}
const noVisit = { 404: { description: 'No such visit, or a cancelled one (problem details)' } }

export const recheckRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/visits/{visitId}/recheck',
  middleware: [practiceRoute('readRecords')],
  summary: 'The recheck a visit asks for',
  description: 'By when, what for, and what was done about it; null when none is asked for, or it took place.',
  request: { params: VisitPath, headers: PracticeHeaders },
  responses: { 200: recheckAnswer, ...noVisit, ...refusals },
})

export const changeRecheckRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/visits/{visitId}/recheck',
  middleware: [practiceRoute('recordVitalSignsAndNote')],
  summary: 'Ask for a recheck',
  description:
    'Writes the recheck as it should stand, or takes it off with null, also once the visit is completed: it is a plan and not part of the record. A visit asks for one at most.',
  request: {
    params: VisitPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: RecheckChange } }, required: true },
  },
  responses: {
    200: recheckAnswer,
    ...noVisit,
    409: { description: 'The patient is recorded as dead (problem details naming `deceased`)' },
    ...refusals,
  },
})

/** The recheck a visit asks for, as the contract writes it; null once it is done. */
async function recheckBody(visitId: string): Promise<VisitRecheck> {
  const row = await recheckOf(visitId)
  const [recheck] = row ? await dueItems([row]) : []
  return { recheck: recheck ?? null }
}

export const getRecheck: RouteHandler<typeof recheckRoute, Env> = async (c) => {
  const { visitId } = c.req.valid('param')
  if (!(await standingVisit(visitId))) return problem(c, 404, 'No such visit')
  return c.json(await recheckBody(visitId), 200)
}

export const putRecheck: RouteHandler<typeof changeRecheckRoute, Env> = async (c) => {
  const { visitId } = c.req.valid('param')
  const asked = c.req.valid('json').recheck
  const visit = await holdVisit(visitId)
  if (!visit) return problem(c, 404, 'No such visit')
  await holdPatient(visit.patientId)
  // One that took place is over: whoever asks now asks for another.
  if (!(await recheckBody(visitId)).recheck) await endRecheck(visitId, 'done')
  if (!asked) await endRecheck(visitId, 'cancelled')
  else if (!(await isAlive(visit.patientId))) return deceasedProblem(c)
  else if ((await askRecheck(visit, asked)) === 'past') {
    return problem(c, 400, 'Validation failed', {
      errors: [{ path: ['recheck', 'dueOn'], code: 'past', message: 'Today or later' }],
    })
  }
  return c.json(await recheckBody(visitId), 200)
}
