import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  DocumentIssue,
  DocumentList,
  DocumentPath,
  DocumentPreview,
  DocumentQuery,
  DocumentRequest,
  FileLink,
  IssuedDocument,
  PracticeHeaders,
  PracticePath,
} from '@vetora/contracts'
import type { Context } from 'hono'
import { invoiceNumbers } from '../modules/billing/index.js'
import { documentsOf, issueDocument, linkToDocument } from '../platform/documents.js'
import { readLogo } from '../platform/logo.js'
import { problem } from '../platform/problem.js'
import { RendererUnavailable } from '../platform/renderer.js'
import { StorageUnavailable } from '../platform/storage.js'
import { composeDocument, type Refusal } from './document-contents.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'
import { waitForRenderer, waitForStorage } from './turns.js'

/**
 * What the clinic prints for a client (#96, #97, #98; spec #95, ADR 0018): what a document would say now, which the
 * screen shows; the document issued, a PDF that stays as it was; what was issued of an animal, a visit or an invoice;
 * and a link to one. What a document is of travels in a body: a consent form's words name what will be done to whom.
 */

const notThere = {
  404: { description: 'No such prescription, visit, invoice or patient (problem details)' },
}

export const documentContentsRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/documents/contents',
  // The preview shows the logo, which the storage keeps.
  middleware: [waitForStorage, practiceRoute('readRecords')],
  summary: 'What a document would say',
  description:
    'Reads a document from the record as it stands, with the language of its client: what the preview shows. It writes nothing.',
  request: {
    params: PracticePath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: DocumentRequest } }, required: true },
  },
  responses: {
    200: { description: 'The contents', content: { 'application/json': { schema: DocumentPreview } } },
    ...notThere,
    409: { description: 'The prescription was cancelled, or the invoice is void or cancelled (problem details)' },
    ...refusals,
    503: { description: 'The practice is being updated, or the storage did not give the logo (problem details)' },
  },
})

export const issueDocumentRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/documents',
  middleware: [waitForRenderer, practiceRoute('issueDocuments')],
  summary: 'Issue a document',
  description:
    'Prints the document to PDF and keeps it as it is. What it says is read from the record now; when the same was issued before, in the same language, that document is the answer.',
  request: {
    params: PracticePath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: DocumentIssue } }, required: true },
  },
  responses: {
    200: { description: 'The document', content: { 'application/json': { schema: IssuedDocument } } },
    ...notThere,
    409: {
      description: 'It is a draft, was cancelled or is void, or the patient has no vaccination (problem details)',
    },
    ...refusals,
    503: {
      description: 'The practice is being updated, or the renderer or the storage did not answer (problem details)',
    },
  },
})

export const documentsRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/documents',
  middleware: [practiceRoute('readRecords')],
  summary: 'The documents issued',
  description: 'What was issued of a patient, of a visit or of an invoice, the newest first.',
  request: { params: PracticePath, headers: PracticeHeaders, query: DocumentQuery },
  responses: {
    200: { description: 'The documents', content: { 'application/json': { schema: DocumentList } } },
    ...refusals,
  },
})

export const documentLinkRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/documents/{documentId}/link',
  middleware: [practiceRoute('readRecords')],
  summary: 'A link to a document',
  description: 'An address of the storage that shows the PDF for five minutes, to whoever has it.',
  request: { params: DocumentPath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The link', content: { 'application/json': { schema: FileLink } } },
    404: { description: 'No such document (problem details)' },
    ...refusals,
  },
})

const refused = (c: Context<Env>, refusal: Refusal) =>
  refusal === 'missing'
    ? problem(c, 404, 'Nothing to print under this id')
    : problem(c, 409, 'It was cancelled, or is void')

type Issued = Awaited<ReturnType<typeof documentsOf>>[number]

/** Documents on the wire, an invoice's with its number. */
async function asJson(documents: Issued[]): Promise<IssuedDocument[]> {
  const numbers = await invoiceNumbers(documents.flatMap(({ invoiceId }) => invoiceId ?? []))
  return documents.map(({ invoiceId, issuedAt, ...document }) => ({
    ...document,
    issuedAt: issuedAt.toISOString(),
    invoiceNumber: numbers.get(invoiceId ?? '') ?? null,
  }))
}

export const postDocumentContents: RouteHandler<typeof documentContentsRoute, Env> = async (c) => {
  const document = await composeDocument(c.req.valid('json'))
  if (typeof document === 'string') return refused(c, document)
  const { contents, language } = document
  try {
    return c.json({ contents, language, logo: await readLogo(contents.clinic.logoHash) }, 200)
  } catch (error) {
    if (error instanceof StorageUnavailable) return problem(c, 503, 'The logo could not be read')
    throw error
  }
}

export const postDocument: RouteHandler<typeof issueDocumentRoute, Env> = async (c) => {
  const { document: asked, language } = c.req.valid('json')
  const document = await composeDocument(asked)
  if (typeof document === 'string') return refused(c, document)
  if (document.contents.isDraft) return problem(c, 409, 'It is a draft')
  if (document.empty) return problem(c, 409, 'The patient has no vaccination')
  try {
    const [issued] = await asJson([await issueDocument(document.of, document.contents, language)])
    return c.json(issued as IssuedDocument, 200)
  } catch (error) {
    if (error instanceof RendererUnavailable) return problem(c, 503, 'The document could not be printed')
    if (error instanceof StorageUnavailable) return problem(c, 503, 'The document could not be stored')
    throw error
  }
}

export const getDocuments: RouteHandler<typeof documentsRoute, Env> = async (c) =>
  c.json({ documents: await asJson(await documentsOf(c.req.valid('query'))) }, 200)

export const getDocumentLink: RouteHandler<typeof documentLinkRoute, Env> = async (c) => {
  const link = await linkToDocument(c.req.valid('param').documentId)
  if (!link) return problem(c, 404, 'No such document')
  c.header('cache-control', 'no-store')
  return c.json({ url: link.url, expiresAt: link.expiresAt.toISOString() }, 200)
}
