import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  AlertList,
  AlertPath,
  ChangeHeaders,
  NewAlert,
  NewOwner,
  NewProblem,
  normalisePhone,
  OwnershipPath,
  PATIENTS_FOUND_MAX,
  PatientDetails,
  PatientLife,
  PatientPath,
  PatientRecord,
  PatientSearch,
  PatientsFound,
  PatientVersion,
  PracticeHeaders,
  PracticePath,
  ProblemChange,
  ProblemList,
  ProblemPath,
  versionOfTag,
  versionTag,
} from '@vetora/contracts'
import type { Context } from 'hono'
import { clientBalances } from '../modules/billing/index.js'
import {
  clientCard,
  clientCards,
  clientExists,
  clientNames,
  clientsNamed,
  clientsReachedAt,
  isRegisteredAs,
  registerClient,
} from '../modules/client/index.js'
import { holdVisit, lastSeen, patientsSeenLast, visitsOf, weightsOf } from '../modules/clinical-record/index.js'
import {
  addProblem,
  alertsOf,
  changeDetails,
  changeLife,
  changeOwner,
  changeProblem,
  clearAlert,
  findPatients,
  ownersOf,
  patientsById,
  problemsOf,
  readPatient,
  setAlert,
} from '../modules/patient/index.js'
import { appointmentsOf, giveToOwner } from '../modules/scheduling/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'
import { detailsProblem } from './registration.js'

/**
 * The patients and one patient's page (spec #83; CR-6, PT-1, PT-4): found by a text, which travels in the body (spec
 * 0001, "API conventions"), read in full, with the problems and alerts kept there (#84), and corrected, given a new
 * owner, or recorded as dead (#85).
 */

export const patientSearchRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/patients/search',
  middleware: [practiceRoute('readRecords')],
  summary: 'Find patients',
  description:
    "The patients, dead or alive, whose name or whose owner's name holds each word of the text, or whose microchip or owner's phone holds its digits; with no text, the ones seen last. A POST, so names and numbers never reach a URL.",
  request: {
    params: PracticePath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: PatientSearch } }, required: true },
  },
  responses: {
    200: { description: 'The patients', content: { 'application/json': { schema: PatientsFound } } },
    ...refusals,
  },
})

async function found(text: string) {
  const asked = PATIENTS_FOUND_MAX + 1
  if (text !== '') {
    return findPatients(text, asked, { named: clientsNamed, reachedAt: clientsReachedAt })
  }
  const ids = await patientsSeenLast(asked)
  const byId = new Map((await patientsById(ids)).map((row) => [row.id, row]))
  return ids.flatMap((id) => byId.get(id) ?? [])
}

export const searchPatients: RouteHandler<typeof patientSearchRoute, Env> = async (c) => {
  const rows = await found(c.req.valid('json').text)
  const shown = rows.slice(0, PATIENTS_FOUND_MAX)
  const [owners, seen] = await Promise.all([
    clientCards(shown.flatMap(({ ownerId }) => ownerId ?? [])),
    lastSeen(shown.map(({ id }) => id)),
  ])
  return c.json(
    {
      patients: shown.map(({ ownerId, ...row }) => ({
        ...row,
        owner: (ownerId && owners.get(ownerId)) || null,
        lastSeenAt: seen.get(row.id)?.toISOString() ?? null,
      })),
      more: rows.length > PATIENTS_FOUND_MAX,
    },
    200,
  )
}

export const patientRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/patients/{patientId}',
  middleware: [practiceRoute('readRecords')],
  summary: 'A patient',
  description:
    'Everything about one patient, dead or alive, but the files: the details, the owner today and the earlier ones, the alerts that stand, the problem list, every weight, every visit that was not cancelled, and what is booked. The version for If-Match is in the ETag.',
  request: { params: PatientPath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The patient', content: { 'application/json': { schema: PatientRecord } } },
    404: { description: 'No such patient (problem details)' },
    ...refusals,
  },
})

/** The problem list as the API answers it. */
const problemList = async (patientId: string) =>
  (await problemsOf(patientId)).map((row) => ({
    ...row,
    openedAt: row.openedAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
  }))

/** Who owns the patient today, with what they owe, and who did before. */
async function ownersBody(patientId: string) {
  const { owner, earlier } = await ownersOf(patientId)
  const [card, balances, names] = await Promise.all([
    owner ? clientCard(owner.clientId) : undefined,
    clientBalances(owner ? [owner.clientId] : []),
    clientNames(earlier.map(({ clientId }) => clientId)),
  ])
  const balance = owner && balances.get(owner.clientId)
  return {
    owner:
      owner && card
        ? {
            ...card,
            from: owner.from,
            balance: balance ? { ...balance, amountMinor: Number(balance.amountMinor) } : null,
          }
        : null,
    earlierOwners: earlier.flatMap(({ clientId, from, to }) => {
      const name = names.get(clientId)
      return name ? [{ ...name, from, to }] : []
    }),
  }
}

export const getPatient: RouteHandler<typeof patientRoute, Env> = async (c) => {
  const { patientId } = c.req.valid('param')
  const patient = await readPatient(patientId)
  if (!patient) return problem(c, 404, 'No such patient')
  const [owners, alerts, problems, weights, visits, appointments] = await Promise.all([
    ownersBody(patientId),
    alertsOf([patientId]),
    problemList(patientId),
    weightsOf(patientId),
    visitsOf(patientId),
    appointmentsOf(patientId),
  ])
  c.header('etag', versionTag(patient.version))
  return c.json(
    {
      ...patient,
      ...owners,
      alerts: alerts.get(patientId) ?? [],
      problems,
      weights: weights.map((row) => ({ ...row, occurredAt: row.occurredAt.toISOString() })),
      visits: visits.map((row) => ({ ...row, startedAt: row.startedAt.toISOString() })),
      appointments: appointments.map(({ id, status, startsAt, type, veterinarian }) => ({
        id,
        status,
        startsAt: startsAt.toISOString(),
        type: type.name,
        veterinarian,
      })),
    },
    200,
  )
}

const problemsAnswer = { description: 'The problem list', content: { 'application/json': { schema: ProblemList } } }

export const addProblemRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/patients/{patientId}/problems/{problemId}',
  middleware: [practiceRoute('keepProblems')],
  summary: 'Add a problem',
  description:
    'Puts a problem on the patient’s list, opened now, at one of their visits or away from one. The id is a UUID v7 the client generates: the same request again changes nothing.',
  request: {
    params: ProblemPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewProblem } }, required: true },
  },
  responses: {
    200: problemsAnswer,
    404: { description: 'No such patient, or no such visit of theirs (problem details)' },
    409: { description: 'The id is another problem (problem details)' },
    ...refusals,
  },
})

export const changeProblemRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/patients/{patientId}/problems/{problemId}/entry',
  middleware: [practiceRoute('keepProblems')],
  summary: 'Change a problem',
  description:
    'Writes the problem as it should stand, against the version in If-Match: resolved now, at one of the patient’s visits or away from one, or active again.',
  request: {
    params: ProblemPath,
    headers: ChangeHeaders,
    body: { content: { 'application/json': { schema: ProblemChange } }, required: true },
  },
  responses: {
    200: problemsAnswer,
    404: { description: 'No such problem of the patient, or no such visit (problem details)' },
    412: { description: 'The problem changed since it was read (problem details)' },
    ...refusals,
  },
})

/** Whether the visit a problem names is the patient's, held until the request ends; true away from a visit. */
async function isOfPatient(visitId: string | null, patientId: string): Promise<boolean> {
  return visitId === null || (await holdVisit(visitId))?.patientId === patientId
}

export const putProblem: RouteHandler<typeof addProblemRoute, Env> = async (c) => {
  const { patientId, problemId: id } = c.req.valid('param')
  const input = c.req.valid('json')
  if (!(await readPatient(patientId))) return problem(c, 404, 'No such patient')
  if (!(await isOfPatient(input.visitId, patientId))) return problem(c, 404, 'No such visit of this patient')
  const outcome = await addProblem({ id, patientId, ...input })
  if (outcome === 'taken') return problem(c, 409, 'The id is another problem')
  return c.json({ problems: await problemList(patientId) }, 200)
}

export const putProblemEntry: RouteHandler<typeof changeProblemRoute, Env> = async (c) => {
  const { patientId, problemId: id } = c.req.valid('param')
  const input = c.req.valid('json')
  if (!(await isOfPatient(input.visitId, patientId))) return problem(c, 404, 'No such visit of this patient')
  const version = versionOfTag(c.req.valid('header')['if-match'])
  switch (await changeProblem({ id, patientId, version, ...input })) {
    case 'missing':
      return problem(c, 404, 'No such problem of this patient')
    case 'stale':
      return problem(c, 412, 'The problem changed since it was read')
    case 'changed':
      return c.json({ problems: await problemList(patientId) }, 200)
  }
}

const alertsAnswer = { description: 'The alerts that stand', content: { 'application/json': { schema: AlertList } } }

export const setAlertRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/patients/{patientId}/alerts/{alertId}',
  middleware: [practiceRoute('keepAlerts')],
  summary: 'Set an alert',
  description:
    'Sets a handling warning whoever touches the patient sees. The id is a UUID v7 the client generates: the same request again changes nothing.',
  request: {
    params: AlertPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewAlert } }, required: true },
  },
  responses: {
    200: alertsAnswer,
    404: { description: 'No such patient (problem details)' },
    409: { description: 'The id is another alert (problem details)' },
    ...refusals,
  },
})

export const clearAlertRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/patients/{patientId}/alerts/{alertId}/clear',
  middleware: [practiceRoute('keepAlerts')],
  summary: 'Clear an alert',
  description:
    'The warning no longer stands; the record keeps it, with who cleared it and when. Clearing it twice changes nothing.',
  request: { params: AlertPath, headers: PracticeHeaders },
  responses: {
    200: alertsAnswer,
    404: { description: 'No such alert of the patient (problem details)' },
    ...refusals,
  },
})

const alertList = async (patientId: string) => ({ alerts: (await alertsOf([patientId])).get(patientId) ?? [] })

export const putAlert: RouteHandler<typeof setAlertRoute, Env> = async (c) => {
  const { patientId, alertId: id } = c.req.valid('param')
  if (!(await readPatient(patientId))) return problem(c, 404, 'No such patient')
  const outcome = await setAlert({ id, patientId, ...c.req.valid('json') })
  if (outcome === 'taken') return problem(c, 409, 'The id is another alert')
  return c.json(await alertList(patientId), 200)
}

export const postClearAlert: RouteHandler<typeof clearAlertRoute, Env> = async (c) => {
  const { patientId, alertId } = c.req.valid('param')
  if ((await clearAlert(patientId, alertId)) === 'missing') return problem(c, 404, 'No such alert of this patient')
  return c.json(await alertList(patientId), 200)
}

const patientChanged = {
  200: { description: 'Changed', content: { 'application/json': { schema: PatientVersion } } },
  412: { description: 'The patient changed since it was read (problem details)' },
}

export const patientDetailsRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/patients/{patientId}/details',
  middleware: [practiceRoute('registerClientsAndPatients')],
  summary: "Correct a patient's details",
  description: 'Writes the details as they should stand, against the version in If-Match.',
  request: {
    params: PatientPath,
    headers: ChangeHeaders,
    body: { content: { 'application/json': { schema: PatientDetails } }, required: true },
  },
  responses: {
    ...patientChanged,
    404: { description: 'No such patient, species or breed (problem details)' },
    409: { description: "The microchip is another patient's (problem details naming the field)" },
    ...refusals,
  },
})

export const patientLifeRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/patients/{patientId}/life',
  middleware: [practiceRoute('registerClientsAndPatients')],
  summary: 'Record a death, or take it back',
  description:
    'Records the day the patient died, not after today nor before the date of birth, or that they are alive after all, against the version in If-Match. The record keeps everything (PT-4).',
  request: {
    params: PatientPath,
    headers: ChangeHeaders,
    body: { content: { 'application/json': { schema: PatientLife } }, required: true },
  },
  responses: { ...patientChanged, 404: { description: 'No such patient (problem details)' }, ...refusals },
})

/** What a change to a patient's own row answers: its new version. */
async function patientVersion(c: Context<Env>, id: string) {
  const patient = await readPatient(id)
  if (!patient) throw new Error('a changed patient is not there')
  c.header('etag', versionTag(patient.version))
  return c.json({ id, version: patient.version }, 200)
}

/** Why a change to a patient's own row was not made. */
const unchanged = (c: Context<Env>, outcome: 'missing' | 'stale') =>
  outcome === 'missing' ? problem(c, 404, 'No such patient') : problem(c, 412, 'The patient changed since it was read')

export const putPatientDetails: RouteHandler<typeof patientDetailsRoute, Env> = async (c) => {
  const { patientId: id } = c.req.valid('param')
  const version = versionOfTag(c.req.valid('header')['if-match'])
  const outcome = await changeDetails({ id, version }, c.req.valid('json'))
  switch (outcome) {
    case 'missing':
    case 'stale':
      return unchanged(c, outcome)
    case 'changed':
      return patientVersion(c, id)
    case 'born-after-death':
      return problem(c, 400, 'Validation failed', {
        errors: [{ path: ['birthDate'], code: 'after_death', message: 'Not after the date of death' }],
      })
    default:
      return detailsProblem(c, outcome, [])
  }
}

export const putPatientLife: RouteHandler<typeof patientLifeRoute, Env> = async (c) => {
  const { patientId: id } = c.req.valid('param')
  const version = versionOfTag(c.req.valid('header')['if-match'])
  const outcome = await changeLife({ id, version }, c.req.valid('json').deceasedOn)
  switch (outcome) {
    case 'missing':
    case 'stale':
      return unchanged(c, outcome)
    case 'in-future':
      return problem(c, 400, 'Validation failed', {
        errors: [{ path: ['deceasedOn'], code: 'future', message: 'Not after today' }],
      })
    case 'before-birth':
      return problem(c, 400, 'Validation failed', {
        errors: [{ path: ['deceasedOn'], code: 'before_birth', message: 'Not before the date of birth' }],
      })
    case 'changed':
      return patientVersion(c, id)
  }
}

export const newOwnerRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/patients/{patientId}/owners/{ownershipId}',
  middleware: [practiceRoute('registerClientsAndPatients')],
  summary: 'Give a patient a new owner',
  description:
    "The client, registered with this request or before it, owns the patient from the practice's today, and the owner the person read no longer does (PT-1). What is booked and who waits go with the patient to the new owner; the visits keep the client they were for. The id is a UUID v7 the client generates: the same request again changes nothing.",
  request: {
    params: OwnershipPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewOwner } }, required: true },
  },
  responses: {
    200: { description: 'The new owner', content: { 'application/json': { schema: PatientVersion } } },
    404: { description: 'No such patient or client (problem details)' },
    409: {
      description:
        'The client owns the patient already, somebody else does than the person read, or an id is another period or another client (problem details)',
    },
    ...refusals,
  },
})

export const putOwner: RouteHandler<typeof newOwnerRoute, Env> = async (c) => {
  const { patientId, ownershipId } = c.req.valid('param')
  const { client, insteadOf } = c.req.valid('json')
  if (client.type === 'existing') {
    if (!(await clientExists(client.id))) return problem(c, 404, 'No such client')
  } else {
    // Validated by the schema, which reads it with the same function.
    const asked = { ...client, phoneNormalised: normalisePhone(client.phone) as string }
    if ((await registerClient(asked)) === 'existing' && !(await isRegisteredAs(asked))) {
      return problem(c, 409, 'The id is another client')
    }
  }
  switch (await changeOwner({ ownershipId, patientId, clientId: client.id, insteadOf })) {
    case 'missing':
      return problem(c, 404, 'No such patient')
    case 'taken':
      return problem(c, 409, 'The id is another period')
    case 'same': {
      const title = 'The client owns the patient already'
      return problem(c, 409, title, { errors: [{ path: ['client'], code: 'same', message: title }] })
    }
    case 'other-owner':
      return problem(c, 409, 'The patient has another owner than the one read')
    case 'changed':
      await giveToOwner(patientId, client.id)
      return patientVersion(c, patientId)
    case 'existing':
      return patientVersion(c, patientId)
  }
}
