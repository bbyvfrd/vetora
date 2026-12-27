import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  AmendmentList,
  AmendmentPath,
  DiagnosisList,
  DiagnosisPath,
  NewAmendment,
  NewDiagnosis,
  PracticeHeaders,
} from '@vetora/contracts'
import {
  addDiagnosis,
  amendmentsOf,
  amendVisit,
  diagnosesOf,
  holdVisit,
  removeDiagnosis,
  standingVisit,
  storedDiagnosis,
} from '../modules/clinical-record/index.js'
import { addProblem } from '../modules/patient/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'

/**
 * What a visit concluded, and what is said of it later (#86; spec #83, stories 10 and 11; ADR 0016): an assistant or a
 * vet lists its diagnoses while it is a draft, and one can open a problem on the patient's list (CR-6); a vet amends it
 * once it is completed, saying why (CR-1). What the database refuses, a change to a completed visit's diagnoses or an
 * amendment of a draft, answers 409 naming its rule, through the request context.
 */

const diagnosesAnswer = {
  description: "The visit's diagnoses",
  content: { 'application/json': { schema: DiagnosisList } },
}

export const addDiagnosisRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/visits/{visitId}/diagnoses/{diagnosisId}',
  middleware: [practiceRoute('recordVitalSignsAndNote')],
  summary: 'Add a diagnosis to a draft visit',
  description:
    "Adds a diagnosis, preliminary or final, and with a problem id puts it on the patient's problem list as opened at this visit. The ids are UUID v7s the client generates: the same request again changes nothing.",
  request: {
    params: DiagnosisPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewDiagnosis } }, required: true },
  },
  responses: {
    200: diagnosesAnswer,
    404: { description: 'No such visit, or a cancelled one (problem details)' },
    409: {
      description:
        'The visit is completed, or an id is another diagnosis or problem, or a diagnosis taken off since (problem details)',
    },
    ...refusals,
  },
})

export const removeDiagnosisRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/visits/{visitId}/diagnoses/{diagnosisId}/remove',
  middleware: [practiceRoute('recordVitalSignsAndNote')],
  summary: 'Take a diagnosis off a draft visit',
  description:
    'The visit no longer lists it; the record keeps it, and a problem it opened stays on the list. Taking it off twice changes nothing.',
  request: { params: DiagnosisPath, headers: PracticeHeaders },
  responses: {
    200: diagnosesAnswer,
    404: { description: 'No such diagnosis of the visit, or the visit is cancelled (problem details)' },
    409: { description: 'The visit is completed (problem details naming the rule)' },
    ...refusals,
  },
})

/** The visit's diagnoses as the API answers them. */
export const diagnosisList = async (visitId: string): Promise<DiagnosisList['diagnoses']> =>
  ((await diagnosesOf([visitId])).get(visitId) ?? []).map(({ visitId: _visit, ...diagnosis }) => diagnosis)

/** The visit's amendments as the API answers them, the oldest first. */
export const amendmentList = async (visitId: string): Promise<AmendmentList['amendments']> =>
  ((await amendmentsOf([visitId])).get(visitId) ?? []).map(({ visitId: _visit, amendedAt, ...amendment }) => ({
    ...amendment,
    amendedAt: amendedAt.toISOString(),
  }))

export const putDiagnosis: RouteHandler<typeof addDiagnosisRoute, Env> = async (c) => {
  const { visitId, diagnosisId: id } = c.req.valid('param')
  const visit = await holdVisit(visitId)
  if (!visit) return problem(c, 404, 'No such visit')
  const diagnosis = { id, visit, ...c.req.valid('json') }
  const stored = await storedDiagnosis(diagnosis)
  if (!stored) {
    const { problemId, text: title } = diagnosis
    const { patientId } = visit
    const opened = problemId ? await addProblem({ id: problemId, patientId, title, note: '', visitId }) : 'added'
    if (opened === 'taken') return problem(c, 409, 'The problem id is another problem')
  }
  if (stored === 'taken' || (!stored && (await addDiagnosis(diagnosis)) === 'taken')) {
    return problem(c, 409, 'The id is another diagnosis, or one taken off')
  }
  return c.json({ diagnoses: await diagnosisList(visitId) }, 200)
}

export const postRemoveDiagnosis: RouteHandler<typeof removeDiagnosisRoute, Env> = async (c) => {
  const { visitId, diagnosisId } = c.req.valid('param')
  if (!(await standingVisit(visitId))) return problem(c, 404, 'No such visit')
  if ((await removeDiagnosis(visitId, diagnosisId)) === 'missing') {
    return problem(c, 404, 'No such diagnosis of this visit')
  }
  return c.json({ diagnoses: await diagnosisList(visitId) }, 200)
}

export const amendRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/visits/{visitId}/amendments/{amendmentId}',
  middleware: [practiceRoute('amendVisits')],
  summary: 'Amend a completed visit',
  description:
    'Says what a section of the note should have said, or adds what belongs to none, with why. The visit stays as it was completed; the note reads as it was last amended (CR-1). The text the person read goes with it, and the amendment is refused when the section says something else by now. The id is a UUID v7 the client generates: the same request again changes nothing.',
  request: {
    params: AmendmentPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewAmendment } }, required: true },
  },
  responses: {
    200: { description: "The visit's amendments", content: { 'application/json': { schema: AmendmentList } } },
    404: { description: 'No such visit, or a cancelled one (problem details)' },
    409: {
      description:
        'The section was amended since it was read, the visit is a draft, or the id is another amendment (problem details)',
    },
    ...refusals,
  },
})

export const putAmendment: RouteHandler<typeof amendRoute, Env> = async (c) => {
  const { visitId, amendmentId: id } = c.req.valid('param')
  // Read and not held: the database takes the visit's lock as it writes, and two sharing it first could not both.
  const visit = await standingVisit(visitId)
  if (!visit) return problem(c, 404, 'No such visit')
  switch (await amendVisit({ id, visit, ...c.req.valid('json') })) {
    case 'stale':
      return problem(c, 409, 'The section was amended since it was read')
    case 'taken':
      return problem(c, 409, 'The id is another amendment')
    case 'amended':
      return c.json({ amendments: await amendmentList(visitId) }, 200)
  }
}
