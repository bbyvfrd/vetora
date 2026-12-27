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
  RecheckHeaders,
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
  bookDue,
  dueBetween,
  endRecheck,
  holdDue,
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
    const status = standingOf(row, appointment)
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

/** An open item as it stands; undefined when there is none, or it is done. */
async function standing(row: OpenItem | undefined): Promise<DueItem | undefined> {
  const [item] = row ? await dueItems([row]) : []
  return item
}

/**
 * Note that an appointment was booked for something the patient is due for. One finished meanwhile stays so (`over`),
 * and the appointment stands without it; one a colleague has booked meanwhile is `booked` already.
 */
export async function bookForDue(
  id: string,
  { patientId, appointmentId }: { patientId: string; appointmentId: string },
): Promise<'noted' | 'over' | 'booked' | 'not-due'> {
  if (!(await holdDue(id, patientId))) return 'not-due'
  const item = await standing(await openItem(id))
  if (!item) return 'over'
  if (item.status === 'booked') return 'booked'
  await bookDue(id, appointmentId)
  return 'noted'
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
  const item = await standing(await openItem(id))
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
    'Writes the recheck as it should stand, or takes it off with null, also once the visit is completed: it is a plan and not part of the record. A visit asks for one at most: a change to it goes against its version in If-Match, and without one nothing is asked for yet.',
  request: {
    params: VisitPath,
    headers: RecheckHeaders,
    body: { content: { 'application/json': { schema: RecheckChange } }, required: true },
  },
  responses: {
    200: recheckAnswer,
    ...noVisit,
    409: { description: 'The patient is recorded as dead (problem details naming `deceased`)' },
    412: { description: 'The recheck changed since it was read (problem details)' },
    ...refusals,
  },
})

/** The recheck a visit asks for, as the contract writes it; null once it is done, and for the dead (PT-4). */
export async function visitRecheck({ id, patientId }: { id: string; patientId: string }): Promise<VisitRecheck> {
  const recheck = await standing(await recheckOf(id))
  return { recheck: recheck && (await isAlive(patientId)) ? recheck : null }
}

/** What stands already is asked for again: nothing to take off, or the same day and reason by somebody who saw none. */
const isAsked = (asked: RecheckChange['recheck'], before: DueItem | undefined) =>
  asked && before
    ? asked.dueOn === before.dueOn && (asked.reason || null) === before.recheck?.reason
    : !asked && !before

export const getRecheck: RouteHandler<typeof recheckRoute, Env> = async (c) => {
  const { visitId } = c.req.valid('param')
  const visit = await standingVisit(visitId)
  if (!visit) return problem(c, 404, 'No such visit')
  return c.json(await visitRecheck(visit), 200)
}

export const putRecheck: RouteHandler<typeof changeRecheckRoute, Env> = async (c) => {
  const { visitId } = c.req.valid('param')
  const asked = c.req.valid('json').recheck
  const visit = await holdVisit(visitId)
  if (!visit) return problem(c, 404, 'No such visit')
  await holdPatient(visit.patientId)
  if (asked && !(await isAlive(visit.patientId))) return deceasedProblem(c)
  const before = await standing(await recheckOf(visitId))
  const read = c.req.valid('header')['if-match']
  if ((read && versionOfTag(read)) !== before?.version) {
    if (read === undefined && isAsked(asked, before)) return c.json(await visitRecheck(visit), 200)
    return problem(c, 412, 'The recheck changed since it was read')
  }
  // One that took place is over: whoever asks now asks for another.
  if (!before) await endRecheck(visitId, 'done')
  if (!asked) await endRecheck(visitId, 'cancelled')
  else if ((await askRecheck(visit, asked)) === 'past') {
    return problem(c, 400, 'Validation failed', {
      errors: [{ path: ['recheck', 'dueOn'], code: 'past', message: 'Today or later' }],
    })
  }
  return c.json(await visitRecheck(visit), 200)
}
