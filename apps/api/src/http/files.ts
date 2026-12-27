import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  type Action,
  FILE_MAX_BYTES,
  FILE_MAX_MB,
  FileLink,
  FileList,
  FilePath,
  NewFile,
  PatientPath,
  PracticeHeaders,
} from '@vetora/contracts'
import type { MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { standingVisit } from '../modules/clinical-record/index.js'
import { patientsById } from '../modules/patient/index.js'
import { attachFile, filesOf, linkToFile, removeFile, typeOfFile } from '../platform/files.js'
import { problem } from '../platform/problem.js'
import { StorageUnavailable } from '../platform/storage.js'
import type { Env } from './env.js'
import { admit, locationRefused, practiceRoute, refusals } from './practice-context.js'
import { storing } from './turns.js'

/**
 * A patient's files (#87; spec #83, stories 12 and 13; ADR 0016): attached through the API, which reads what the bytes
 * are, listed, read by a link the storage honours for five minutes, and taken off. The name a file came with travels
 * in the form and in the list, never in an address.
 */

/** The parts of a form around the file itself: their headers, the kind and the visit. */
const FORM_AROUND_BYTES = 64 * 1024
/** What a route takes: how large, of which types, and what it says of any other. */
type Takes = {
  maxBytes: number
  tooLarge: string
  isTaken: (sent: File) => Promise<boolean>
  notTaken: string
}
const notAttachable = 'Not a PDF, a JPEG, a PNG or a WebP'

/**
 * The file received before the practice's transaction opens, which would otherwise stand open for as long as a slow
 * connection takes: only from someone who may attach one, no larger than allowed, and of a type its first bytes say.
 * What it reads, Hono keeps, so the validation after it does not read the request again. A storage that is slow makes
 * the files wait for each other here, and nobody else for them.
 */
export function receiveFile(action: Action, { maxBytes, tooLarge, isTaken, notTaken }: Takes): MiddlewareHandler<Env> {
  const limited = bodyLimit({
    maxSize: maxBytes + FORM_AROUND_BYTES,
    onError: (c) => problem(c, 413, tooLarge),
  })
  return async (c, next) => {
    const admitted = await admit(c, action, () => locationRefused(c))
    if (admitted instanceof Response) return admitted
    return limited(c, async () => {
      const form = await c.req.formData().catch(() => undefined)
      const sent = form?.get('file')
      if (!form) c.res = problem(c, 400, 'The form could not be read')
      // The route's validation says what is missing.
      else if (!(sent instanceof File)) await next()
      else if (sent.size > maxBytes) c.res = problem(c, 413, tooLarge)
      else if (!(await isTaken(sent))) c.res = problem(c, 415, notTaken)
      else await storing(next)
    })
  }
}

const attachable: Takes = {
  maxBytes: FILE_MAX_BYTES,
  tooLarge: `The file is larger than ${FILE_MAX_MB} MB`,
  isTaken: async (sent) => (await typeOfFile(sent)) !== undefined,
  notTaken: notAttachable,
}

const filesAnswer = { description: "The patient's files", content: { 'application/json': { schema: FileList } } }

export const filesRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/patients/{patientId}/files',
  middleware: [practiceRoute('readRecords')],
  summary: 'The files of a patient',
  description: 'Every file attached to the patient or to a visit of theirs, the newest first; those taken off are out.',
  request: { params: PatientPath, headers: PracticeHeaders },
  responses: { 200: filesAnswer, 404: { description: 'No such patient (problem details)' }, ...refusals },
})

export const attachFileRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/patients/{patientId}/files/{fileId}',
  middleware: [receiveFile('attachFiles', attachable), practiceRoute('attachFiles')],
  summary: 'Attach a file to a patient',
  description: `Stores a PDF, a JPEG, a PNG or a WebP of ${FILE_MAX_MB} MB or less, told by its first bytes, and attaches it to the patient and to a visit of theirs when one is named. The id is a UUID v7 the client generates: the same request again changes nothing.`,
  request: {
    params: FilePath,
    headers: PracticeHeaders,
    body: { content: { 'multipart/form-data': { schema: NewFile } }, required: true },
  },
  responses: {
    200: filesAnswer,
    404: { description: 'No such patient, or no such visit of theirs, or a cancelled one (problem details)' },
    409: { description: 'The id is another file, or one taken off since (problem details)' },
    413: { description: `The file is larger than ${FILE_MAX_MB} MB (problem details)` },
    415: { description: 'The file is none of the types that may be attached (problem details)' },
    ...refusals,
    503: { description: 'The practice is being updated, or the storage did not answer (problem details)' },
  },
})

export const fileLinkRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/patients/{patientId}/files/{fileId}/link',
  middleware: [practiceRoute('readRecords')],
  summary: 'A link to a file',
  description: 'An address of the storage that shows the file for five minutes, to whoever has it.',
  request: { params: FilePath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The link', content: { 'application/json': { schema: FileLink } } },
    404: { description: 'No such file of the patient, or it was taken off (problem details)' },
    ...refusals,
  },
})

export const removeFileRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/patients/{patientId}/files/{fileId}/remove',
  middleware: [practiceRoute('attachFiles')],
  summary: 'Take a file off a patient',
  description:
    'For one attached by mistake: no list shows it and no link is given to it. The record keeps it. Taking it off twice changes nothing.',
  request: { params: FilePath, headers: PracticeHeaders },
  responses: {
    200: filesAnswer,
    404: { description: 'No such file of the patient (problem details)' },
    ...refusals,
  },
})

const fileList = async (patientId: string): Promise<FileList> => ({
  files: (await filesOf(patientId)).map(({ uploadedAt, ...file }) => ({
    ...file,
    uploadedAt: uploadedAt.toISOString(),
  })),
})

export const getFiles: RouteHandler<typeof filesRoute, Env> = async (c) => {
  const { patientId } = c.req.valid('param')
  if ((await patientsById([patientId])).length === 0) return problem(c, 404, 'No such patient')
  return c.json(await fileList(patientId), 200)
}

export const putFile: RouteHandler<typeof attachFileRoute, Env> = async (c) => {
  const { patientId, fileId: id } = c.req.valid('param')
  const { file: sent, kind, visitId = null } = c.req.valid('form')
  const contentType = await typeOfFile(sent)
  if (!contentType) return problem(c, 415, notAttachable)
  if ((await patientsById([patientId])).length === 0) return problem(c, 404, 'No such patient')
  if (visitId && (await standingVisit(visitId))?.patientId !== patientId) {
    return problem(c, 404, 'No such visit of this patient')
  }
  try {
    if ((await attachFile({ id, patientId, visitId, kind, sent, contentType })) === 'taken') {
      return problem(c, 409, 'The id is another file, or one taken off')
    }
  } catch (error) {
    if (error instanceof StorageUnavailable) return problem(c, 503, 'The file could not be stored')
    throw error
  }
  return c.json(await fileList(patientId), 200)
}

export const getFileLink: RouteHandler<typeof fileLinkRoute, Env> = async (c) => {
  const { patientId, fileId } = c.req.valid('param')
  const link = await linkToFile(patientId, fileId)
  if (!link) return problem(c, 404, 'No such file of this patient')
  c.header('cache-control', 'no-store')
  return c.json({ url: link.url, expiresAt: link.expiresAt.toISOString() }, 200)
}

export const postRemoveFile: RouteHandler<typeof removeFileRoute, Env> = async (c) => {
  const { patientId, fileId } = c.req.valid('param')
  if ((await removeFile(patientId, fileId)) === 'missing') return problem(c, 404, 'No such file of this patient')
  return c.json(await fileList(patientId), 200)
}
