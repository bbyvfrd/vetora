import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DocumentPreview, DocumentRequest, IssuedDocument } from '@vetora/contracts'
import { samples } from '@vetora/documents/samples'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { i18next, setLanguage } from '../i18n'
import { meOf, renderApp } from '../test-support'
import { emptyInvoice, issuedOf, me, stubPrescriptionApi, visit, visitId } from './prescription-test-support'

/**
 * What a visit's page prints (#96, #97; spec #95, stories 1 to 3 and 7), seam 3: which document each button asks for,
 * and the list of what was issued. The preview itself is PrintDocument.test.tsx's.
 */

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const t = (key: string, options?: Record<string, string>) => i18next.t(key as 'action.save', options)
const practice = `/api/p/${me.practice.id}`
const prescription = issuedOf()
const line = {
  id: '019a3f00-0000-7000-8000-0000000001b1',
  kind: 'service',
  serviceId: '019a3f00-0000-7000-8000-0000000005e1',
  description: { az: 'Müayinə', ru: 'Осмотр', en: 'Consultation' },
  quantity: 1,
  unit: null,
  productId: null,
  batches: [],
  available: null,
  actId: null,
  unitPriceMinor: 2000,
  grossMinor: 2000,
  discount: null,
  totalMinor: 2000,
} as const
const issuedInvoice = {
  ...emptyInvoice,
  status: 'issued' as const,
  number: '2026-41',
  issuedAt: '2026-10-27T05:40:00.000Z',
  lines: [{ ...line, batches: [] }],
  subtotalMinor: 2000,
  totalMinor: 2000,
  remainderMinor: 2000,
}
const document = (id: string, more: Partial<IssuedDocument>): IssuedDocument => ({
  id: `019a3f00-0000-7000-8000-00000000d0${id}`,
  kind: 'prescription',
  language: 'az',
  issuedAt: '2026-10-27T05:50:00.000Z',
  issuedBy: { id: me.id, displayName: 'Leyla Həsənova' },
  visitId,
  invoiceNumber: null,
  ...more,
})

/** The visit's page with an issued prescription and invoice; the contents asked for, and the queries of the lists. */
function open() {
  const { server } = stubPrescriptionApi(fetchMock, [prescription], meOf({ language: 'en' }))
  server.invoice = issuedInvoice
  const asked: DocumentRequest[] = []
  const lists: string[] = []
  const answers = fetchMock.getMockImplementation() as typeof fetch
  fetchMock.mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(String(input), init)
    const { pathname, search } = new URL(request.url)
    if (pathname === `${practice}/documents/contents`) {
      const wanted = (await request.json()) as DocumentRequest
      asked.push(wanted)
      return Response.json({ contents: samples[wanted.kind], language: 'az', logo: null } satisfies DocumentPreview)
    }
    if (pathname === `${practice}/documents`) {
      lists.push(search)
      const documents = [
        document('b2', { kind: 'invoice', invoiceNumber: '2026-41' }),
        document('b1', { language: 'ru' }),
      ]
      return Response.json({ documents })
    }
    return answers(input, init)
  })
  renderApp(`/visits/${visitId}`)
  return { asked, lists }
}

describe('what a visit prints (#96, #97, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    setLanguage('en')
    dismissToast()
  })

  it('each button opens the preview of its own document', async () => {
    const user = userEvent.setup()
    const { asked } = open()
    for (const [name, document] of [
      [`${t('action.print')}: ${t('prescription.title')}`, { kind: 'prescription', prescriptionId: prescription.id }],
      [RegExp(`^${t('action.print')}: .*2026-41`), { kind: 'invoice', invoiceId: issuedInvoice.id }],
      [t('document.kind.discharge_summary'), { kind: 'discharge_summary', visitId: visit.id }],
    ] as [string | RegExp, DocumentRequest][]) {
      await user.click(await screen.findByRole('button', { name }))
      expect(await screen.findByRole('article')).toBeInTheDocument()
      expect(asked.at(-1)).toEqual(document)
      await user.click(screen.getByRole('button', { name: t('action.close') }))
    }
  })

  it("lists what was issued of the visit, in the API's order, the newest first", async () => {
    const { lists } = open()
    const list = await screen.findByRole('list', { name: t('document.title') })
    const [first, second] = within(list).getAllByRole('listitem')
    expect(first).toHaveTextContent(t('invoice.numbered', { number: '2026-41' }))
    expect(second).toHaveTextContent(t('document.kind.prescription'))
    expect(lists).toEqual([`?visitId=${visitId}`])
  })
})
