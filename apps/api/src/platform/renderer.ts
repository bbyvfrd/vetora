import { DOCUMENT_TEMPLATE_VERSION, type DocumentContents, type RenderRequest } from '@vetora/contracts'
import { loadConfig } from './config.js'
import type { LangCode } from './db/domains.js'
import { reportError } from './reports.js'
import { practiceContext } from './request-context.js'

/**
 * The renderer beside the API (ADR 0018), which prints a document's contents to PDF: no browser engine runs in the
 * process that serves the clinics. What it is sent names people, so nothing of it, or of its answer, is logged.
 */

/** The renderer refused, or did not answer in time: nothing was printed, and it may be asked again. */
export class RendererUnavailable extends Error {}

/** Longer than it takes to print, with a cold start of the browser; a transaction waits for it. */
const PRINT_WITHIN_MS = 20_000

/** The document as a PDF, with the logo its contents name. */
export async function printDocument(
  contents: DocumentContents,
  language: LangCode,
  logo: RenderRequest['logo'],
): Promise<Uint8Array<ArrayBuffer>> {
  const asked: RenderRequest = { contents, language, templateVersion: DOCUMENT_TEMPLATE_VERSION, logo }
  const { log } = practiceContext()
  let failure: unknown
  const answer = await fetch(new URL('/render', loadConfig().RENDERER_URL), {
    method: 'POST',
    // The request's id, so that the two services' logs can be read together.
    headers: { 'content-type': 'application/json', 'x-request-id': String(log.bindings().requestId ?? '') },
    body: JSON.stringify(asked),
    signal: AbortSignal.timeout(PRINT_WITHIN_MS),
  })
    .then(async (response) => ({ status: response.status, bytes: new Uint8Array(await response.arrayBuffer()) }))
    .catch((error: unknown) => {
      failure = error
      return undefined
    })
  if (answer?.status === 200) return answer.bytes
  const unavailable = new RendererUnavailable('the renderer did not print the document', { cause: failure })
  reportError('a document could not be printed', unavailable, { status: answer?.status, kind: contents.kind }, log)
  throw unavailable
}
