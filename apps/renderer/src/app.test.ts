import { inflateSync } from 'node:zlib'
import { DOCUMENT_TEMPLATE_VERSION, type DocumentContents } from '@vetora/contracts'
import { samples } from '@vetora/documents/samples'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { app } from './app.js'
import { log } from './log.js'
import { closeBrowser } from './print.js'

/**
 * The renderer against the real Chromium (ADR 0018): the one Playwright pins, or CHROMIUM_PATH's. What the sheets say
 * is proven in packages/documents; here, that it comes out as a PDF on the right paper.
 */

afterAll(closeBrowser)

const render = (contents: unknown, asked: object = {}) =>
  app.request('/render', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      contents,
      language: 'az',
      templateVersion: DOCUMENT_TEMPLATE_VERSION,
      logo: null,
      ...asked,
    }),
  })

/** Everything written in a PDF, its streams unpacked. */
function innards(pdf: Buffer): string {
  const text = pdf.toString('latin1')
  const streams = [...text.matchAll(/stream\r?\n/g)].map((match) => {
    const from = match.index + match[0].length
    try {
      return inflateSync(pdf.subarray(from, text.indexOf('endstream', from))).toString('latin1')
    } catch {
      return ''
    }
  })
  return [text, ...streams].join('\n')
}

/** The papers of a PDF's pages, in points. */
const papersOf = (pdf: string) =>
  [...pdf.matchAll(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)/g)].map(([, width, height]) =>
    [width, height].map((side) => Math.round(Number(side))),
  )

const A4 = [595, 842]
const A5 = [420, 595]

describe('the renderer', () => {
  it.each([
    ['prescription', A5],
    ['discharge_summary', A4],
    ['invoice', A4],
    ['vaccination_certificate', A4],
    ['consent_form', A4],
  ] as const)('prints the %s on one page of its paper, in the clinic’s font', async (kind, paper) => {
    const answer = await render(samples[kind])
    expect(answer.status).toBe(200)
    expect(answer.headers.get('content-type')).toBe('application/pdf')
    const pdf = innards(Buffer.from(await answer.arrayBuffer()))
    expect(pdf.startsWith('%PDF-')).toBe(true)
    const papers = papersOf(pdf)
    expect(papers).toHaveLength(1)
    papers[0]?.forEach((side, index) => {
      expect(Math.abs(side - (paper[index] ?? 0))).toBeLessThanOrEqual(1)
    })
    expect(pdf).toContain('Roboto')
    // The letters can be read back out of it: the font says which each is, Azerbaijani's own among them.
    expect(pdf).toMatch(/<0259>/i)
  })

  it('goes on to another page when the lines do not fit on one', async () => {
    const [line] = samples.invoice.lines
    const lines = Array.from({ length: 60 }, (_, index) => ({
      ...line,
      id: `019b0000-0000-7000-8000-${String(index).padStart(12, '0')}`,
    }))
    const answer = await render({ ...samples.invoice, lines })
    expect(papersOf(innards(Buffer.from(await answer.arrayBuffer()))).length).toBeGreaterThan(1)
  })

  it('refuses what is no document, and an API of another version, and repeats nothing of it', async () => {
    const warned = vi.spyOn(log, 'warn')
    const wrong = { ...samples.prescription, veterinarian: 5, client: { lastName: 'Məmmədova' } }
    const answer = await render(wrong)
    expect(answer.status).toBe(400)
    expect(answer.headers.get('content-type')).toBe('application/problem+json')
    expect(await answer.text()).not.toContain('Məmmədova')
    expect(JSON.stringify(warned.mock.calls)).not.toContain('Məmmədova')
    expect((await render(samples.prescription, { templateVersion: DOCUMENT_TEMPLATE_VERSION + 1 })).status).toBe(409)
    expect((await app.request('/render', { method: 'POST', body: '{' })).status).toBe(400)
  })

  it('logs a print with the id the API sent, and nothing the document says', async () => {
    const logged = vi.spyOn(log, 'info')
    const answer = await app.request('/render', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'request-of-the-api' },
      body: JSON.stringify({
        contents: samples.consent_form,
        language: 'az',
        templateVersion: DOCUMENT_TEMPLATE_VERSION,
        logo: null,
      }),
    })
    expect(answer.status).toBe(200)
    expect(logged.mock.calls).toEqual([
      [
        {
          requestId: 'request-of-the-api',
          kind: 'consent_form',
          language: 'az',
          bytes: expect.any(Number),
          ms: expect.any(Number),
        },
        'printed',
      ],
    ])
  })

  it('prints text as text, whatever is typed', async () => {
    const contents: DocumentContents = {
      ...samples.consent_form,
      procedure: '<script>document.title = "x"</script><img src="http://127.0.0.1:9/x.png">',
    }
    expect((await render(contents)).status).toBe(200)
  })

  it('says that it runs', async () => {
    expect((await app.request('/up')).status).toBe(200)
  })
})
