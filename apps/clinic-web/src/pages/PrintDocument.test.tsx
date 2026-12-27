import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DocumentContents, DocumentPreview, IssuedDocument, PatientPreventive } from '@vetora/contracts'
import { samples } from '@vetora/documents/samples'
import { languageNames, languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { i18next, setLanguage } from '../i18n'
import {
  type Answer,
  axeOptions,
  meOf,
  problemAnswer,
  quietSchedule,
  type Routes,
  renderApp,
  stubApi,
  violationsOf,
} from '../test-support'
import { recordOf } from './patient-test-support'

/**
 * What is printed for a client (#96, #97, #98; spec #95, stories 1 to 7), seam 3, from the patient's page: the
 * certificate among the vaccinations, the consent form and the list of what was issued among the files. The Print of a
 * prescription and of an invoice opens the same preview.
 */

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const t = (key: string, options?: Record<string, string>) => i18next.t(key as 'action.save', options)
const me = meOf()
const patient = recordOf()
const practice = `/api/p/${me.practice.id}`
const certificate: IssuedDocument = {
  id: '019a3f00-0000-7000-8000-00000000d0c1',
  kind: 'vaccination_certificate',
  language: 'ru',
  issuedAt: '2026-10-05T06:00:00.000Z',
  issuedBy: { id: '019a3f00-0000-7000-8000-0000000000d1', displayName: 'Tural Quliyev' },
  visitId: null,
  invoiceNumber: null,
}
const invoice: IssuedDocument = {
  ...certificate,
  id: '019a3f00-0000-7000-8000-00000000d0c2',
  kind: 'invoice',
  language: 'az',
  invoiceNumber: '2026-41',
}
const rabies = { id: '019a3f00-0000-7000-8000-000000000d01', name: { az: 'Quduzluq', ru: 'Бешенство', en: 'Rabies' } }
const records: PatientPreventive['records'] = [
  {
    id: '019a3f00-0000-7000-8000-000000000e01',
    protocol: { ...rabies, kind: 'vaccine' },
    givenOn: '2026-03-02',
    nextDueOn: null,
    source: { at: 'elsewhere', product: 'Rabisin', batchNumber: null },
    recordedBy: certificate.issuedBy,
  },
]

type Stub = {
  contents?: DocumentContents
  preview?: () => Answer
  issue?: () => Answer
  given?: PatientPreventive['records']
  documents?: IssuedDocument[]
}

function stub({
  contents = samples.vaccination_certificate,
  preview = () => Response.json({ contents, language: 'ru', logo: null } satisfies DocumentPreview),
  issue = () => Response.json(certificate),
  given = records,
  documents = [],
}: Stub = {}) {
  const routes: Routes = {
    'GET /api/me': () => Response.json(meOf({ language: i18next.language as 'az' })),
    ...quietSchedule(me),
    [`GET ${practice}/patients/${patient.id}`]: () => Response.json(patient),
    [`GET ${practice}/patients/${patient.id}/files`]: () => Response.json({ files: [] }),
    [`GET ${practice}/patients/${patient.id}/preventive`]: () =>
      Response.json({ records: given, due: [], protocols: [] } satisfies PatientPreventive),
    [`GET ${practice}/documents`]: () => Response.json({ documents }),
    [`POST ${practice}/documents/contents`]: preview,
    [`POST ${practice}/documents`]: issue,
    [`GET ${practice}/documents/${certificate.id}/link`]: () =>
      Response.json({ url: 'http://storage/x?signed', expiresAt: '2026-10-05T06:05:00.000Z' }),
  }
  return stubApi(fetchMock, routes)
}

/** The tab a press opens, which the browser gives as `blocked` does not. */
function tab({ blocked = false } = {}) {
  const [replace, close] = [vi.fn(), vi.fn()]
  const opened = { opener: window as unknown, location: { replace }, close }
  vi.spyOn(window, 'open').mockImplementation(() => (blocked ? null : (opened as unknown as Window)))
  return { replace, close }
}

const user = userEvent.setup()
async function openTab(name: 'patient.vaccinations' | 'patient.files') {
  renderApp(`/patients/${patient.id}`)
  await user.click(await screen.findByRole('tab', { name: t(name) }))
}
const press = async (name: string) => user.click(await screen.findByRole('button', { name }))
async function openCertificate() {
  await openTab('patient.vaccinations')
  await press(t('document.kind.vaccination_certificate'))
  await screen.findByRole('article')
}
const sheet = () => screen.getByRole('article')

describe('the documents printed for a client (#96, #97, #98, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    setLanguage('az')
    dismissToast()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each(languages)(
    "in %s: the preview starts in the client's language, prints in another once chosen, and opens the PDF; axe finds no violation",
    async (language) => {
      setLanguage(language)
      const asked = stub()
      const { replace } = tab()
      await openCertificate()
      expect(sheet()).toHaveAttribute('lang', 'ru')
      expect(within(sheet()).getByRole('heading', { level: 1 })).toHaveTextContent('Справка о вакцинации')
      const choices = within(screen.getByRole('group', { name: t('document.language') }))
      expect(choices.getByRole('button', { name: languageNames.ru })).toHaveAttribute('aria-pressed', 'true')
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await user.click(choices.getByRole('button', { name: languageNames.az }))
      expect(sheet()).toHaveAttribute('lang', 'az')
      await press(t('document.issue'))
      expect(await screen.findByText(t('toast.document.issued'))).toBeInTheDocument()
      expect(replace).toHaveBeenCalledWith('http://storage/x?signed')
      expect(asked.filter(({ path }) => path === `${practice}/documents`).map(({ body }) => body)).toContainEqual({
        document: { kind: 'vaccination_certificate', patientId: patient.id },
        language: 'az',
      })
      expect(screen.queryByRole('article')).toBeNull()
    },
  )

  it('a draft is marked across the page and printed by the browser, with nothing issued', async () => {
    const asked = stub({ contents: { ...samples.prescription, isDraft: true, issuedOn: null } })
    const print = vi.fn()
    vi.stubGlobal('print', print)
    await openCertificate()
    expect(within(sheet()).getByText('Черновик')).toBeInTheDocument()
    await press(t('action.print'))
    expect(print).toHaveBeenCalledOnce()
    expect(asked.some(({ path }) => path === `${practice}/documents`)).toBe(false)
  })

  it.each([
    ['the renderer does not answer', () => problemAnswer(503, 'Not printed'), 'error.document.issue.title'],
    ['there is no connection', () => 'offline', 'error.document.issue.title'],
    ['it was cancelled meanwhile', () => problemAnswer(409, 'Cancelled'), 'error.document.changed.title'],
  ] as [string, () => Answer, string][])('nothing is saved when %s, and the tab is closed', async (_, issue, title) => {
    stub({ issue })
    const { close, replace } = tab()
    await openCertificate()
    await press(t('document.issue'))
    expect(await screen.findByText(t(title))).toBeInTheDocument()
    expect(close).toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    expect(sheet()).toBeInTheDocument()
    expect(screen.queryByText(t('toast.document.issued'))).toBeNull()
  })

  it('says so when the browser opens no tab, or when there is nothing to print any more', async () => {
    stub()
    tab({ blocked: true })
    await openCertificate()
    await press(t('document.issue'))
    expect(await screen.findByText(t('error.file.open.title'))).toBeInTheDocument()
    await press(t('action.close'))

    stub({ preview: () => problemAnswer(409, 'Void') })
    await press(t('document.kind.vaccination_certificate'))
    expect(await screen.findByText(t('error.document.changed.title'))).toBeInTheDocument()
    expect(screen.getByRole('button', { name: t('document.issue') })).toBeDisabled()
  })

  it('an animal with no vaccination has no certificate to print', async () => {
    stub({ given: records.map((record) => ({ ...record, protocol: { ...record.protocol, kind: 'deworming' } })) })
    await openTab('patient.vaccinations')
    expect(await screen.findByText('Quduzluq')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t('document.kind.vaccination_certificate') })).toBeNull()
  })

  it.each(languages)(
    'in %s: a consent form is filled in, looked at, changed and printed; axe finds no violation',
    async (language) => {
      setLanguage(language)
      const asked = stub({ contents: samples.consent_form })
      tab()
      await openTab('patient.files')
      await press(t('document.kind.consent_form'))
      const dialog = within(screen.getByRole('dialog', { name: t('document.consent.fill') }))
      await user.click(dialog.getByRole('button', { name: t('document.consent.preview') }))
      expect(await dialog.findByText(t('field.consentProcedure'))).toBeInTheDocument()
      expect(dialog.getByRole('textbox')).toHaveFocus()
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await user.selectOptions(dialog.getByRole('combobox'), 'euthanasia')
      await user.type(dialog.getByRole('textbox'), 'Evtanaziya')
      await user.click(dialog.getByRole('button', { name: t('document.consent.preview') }))
      expect(await screen.findByRole('article')).toBeInTheDocument()

      // Closed, it goes back to what was typed.
      await press(t('action.close'))
      expect(screen.getByRole('textbox', { name: RegExp(t('document.consent.procedure')) })).toHaveValue('Evtanaziya')
      await user.type(screen.getByRole('textbox', { name: RegExp(t('document.consent.procedure')) }), ', evdə')
      await press(t('document.consent.preview'))
      await screen.findByRole('article')
      await press(t('document.issue'))
      expect(await screen.findByText(t('toast.document.issued'))).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(asked.findLast(({ path, method }) => path === `${practice}/documents` && method === 'POST')?.body).toEqual(
        {
          document: {
            kind: 'consent_form',
            patientId: patient.id,
            visitId: null,
            scope: 'euthanasia',
            procedure: 'Evtanaziya, evdə',
          },
          language: 'ru',
        },
      )
    },
  )

  it.each(languages)(
    'in %s: what was issued is listed with its language and who issued it, and opens in a tab; axe finds no violation',
    async (language) => {
      setLanguage(language)
      stub({ documents: [certificate, invoice] })
      const { replace } = tab()
      await openTab('patient.files')
      const [first, second] = within(await screen.findByRole('list', { name: t('document.title') })).getAllByRole(
        'listitem',
      )
      expect(first).toHaveTextContent(t('document.kind.vaccination_certificate'))
      expect(first).toHaveTextContent('Tural Quliyev')
      expect(first).toHaveTextContent(languageNames.ru)
      expect(second).toHaveTextContent(t('invoice.numbered', { number: '2026-41' }))
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      await user.click(within(first as HTMLElement).getByRole('button'))
      await waitFor(() => expect(replace).toHaveBeenCalledWith('http://storage/x?signed'))

      // No link for the invoice: the stub has none.
      await user.click(within(second as HTMLElement).getByRole('button'))
      expect(await screen.findByText(t('error.file.open.title'))).toBeInTheDocument()
    },
  )

  it('nobody signs for the dead', async () => {
    stub()
    const routes = fetchMock.getMockImplementation() as typeof fetch
    fetchMock.mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      return url.endsWith(`/patients/${patient.id}`)
        ? Promise.resolve(Response.json({ ...patient, lifeStatus: 'deceased', deceasedOn: '2026-10-01' }))
        : routes(input, init)
    })
    await openTab('patient.files')
    expect(await screen.findByText(t('empty.documents.title'))).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t('document.kind.consent_form') })).toBeNull()
  })
})
