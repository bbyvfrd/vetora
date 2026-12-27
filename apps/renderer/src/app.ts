import { DOCUMENT_TEMPLATE_VERSION, RenderRequest } from '@vetora/contracts'
import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { type RequestIdVariables, requestId } from 'hono/request-id'
import { log } from './log.js'
import { print } from './print.js'

/**
 * The renderer's one route (ADR 0018): the contents of a document in, its PDF out. Only the API reaches it, on the
 * network the two share. A refusal is problem details, says what kind it is and never what was in the request, which
 * names people; it and the log carry the id of the request to the API, which the API sends along.
 */

/** Far above what the longest visit writes with the largest logo, a third longer in base64. */
const CONTENTS_MAX_BYTES = 2 * 1024 * 1024

type Env = { Variables: RequestIdVariables }

export const app = new Hono<Env>()
app.use('*', requestId())

/** Problem details (RFC 9457), as the API answers. */
const problem = (c: Context<Env>, status: 400 | 409 | 413 | 500, title: string) =>
  c.json({ type: 'about:blank', title, status, requestId: c.get('requestId') }, status, {
    'content-type': 'application/problem+json',
  })

app.get('/up', (c) => c.text('ok'))

const smallEnough = bodyLimit({
  maxSize: CONTENTS_MAX_BYTES,
  onError: (c) => problem(c, 413, 'Too long to be a document'),
})

app.post('/render', smallEnough, async (c) => {
  const requestId = c.get('requestId')
  const asked = RenderRequest.safeParse(await c.req.json().catch(() => undefined))
  if (!asked.success) {
    log.warn({ requestId, fields: asked.error.issues.map((issue) => issue.path.join('.')) }, 'not a document')
    return problem(c, 400, 'Not a document')
  }
  const { contents, language, templateVersion } = asked.data
  if (templateVersion !== DOCUMENT_TEMPLATE_VERSION) {
    log.error(
      { requestId, asked: templateVersion, own: DOCUMENT_TEMPLATE_VERSION },
      'the API is of another template version',
    )
    return problem(c, 409, 'Another template version')
  }
  const from = performance.now()
  try {
    const pdf = await print(asked.data)
    log.info(
      { requestId, kind: contents.kind, language, bytes: pdf.byteLength, ms: Math.round(performance.now() - from) },
      'printed',
    )
    return c.body(new Uint8Array(pdf), 200, { 'content-type': 'application/pdf' })
  } catch (error) {
    // Playwright's messages name the browser and the step, not the page's text.
    log.error(
      { requestId, kind: contents.kind, error: error instanceof Error ? error.message : String(error) },
      'not printed',
    )
    return problem(c, 500, 'The document could not be printed')
  }
})
