import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FILE_MAX_BYTES, type PatientFile } from '@vetora/contracts'
import { languages } from '@vetora/i18n'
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
  renderApp,
  stubApi,
  violationsOf,
} from '../test-support'
import { recordOf } from './patient-test-support'

/** The files of a patient on their page (#87; spec #83, stories 12 and 13), seam 3. */

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const t = i18next.t
const me = meOf()
const patient = recordOf()
const path = `/api/p/${me.practice.id}/patients/${patient.id}`
const lab: PatientFile = {
  id: '019a3f00-0000-7000-8000-00000000f001',
  kind: 'lab_pdf',
  name: 'Reks analiz.pdf',
  contentType: 'application/pdf',
  sizeBytes: 2_500_000,
  visitId: patient.visits[0]?.id ?? null,
  uploadedAt: '2026-10-05T06:00:00.000Z',
  uploadedBy: { id: '019a3f00-0000-7000-8000-0000000000d1', displayName: 'Tural Quliyev' },
}
const photo: PatientFile = {
  ...lab,
  id: '019a3f00-0000-7000-8000-00000000f002',
  kind: 'photo',
  name: '',
  contentType: 'image/jpeg',
  sizeBytes: 300,
}

type Stub = { files?: PatientFile[]; attach?: () => Answer; link?: () => Answer }

function stubPatient({ files = [lab, photo], attach, link }: Stub = {}, who = me) {
  return stubApi(fetchMock, {
    'GET /api/me': () => Response.json(who),
    ...quietSchedule(me),
    [`GET ${path}`]: () => Response.json(patient),
    [`GET ${path}/files`]: () => Response.json({ files }),
    [`GET ${path}/files/${lab.id}/link`]:
      link ?? (() => Response.json({ url: 'http://storage/x?signed', expiresAt: '2026-10-05T06:05:00.000Z' })),
    [`POST ${path}/files/${lab.id}/remove`]: () => Response.json({ files: [photo] }),
    [`PUT ${path}/files/*`]: () => attach?.() ?? Response.json({ files: [lab, photo, ...files] }),
  })
}

async function openFiles() {
  renderApp(`/patients/${patient.id}`)
  await userEvent.setup().click(await screen.findByRole('tab', { name: t('patient.files') }))
  await screen.findByRole('list', { name: t('patient.files') })
}
const listed = () => within(screen.getByRole('list', { name: t('patient.files') })).getAllByRole('listitem')
const fileOf = (name: string, type: string) => new File(['bytes'], name, { type })
const pick = (file: File) =>
  userEvent.setup({ applyAccept: false }).upload(screen.getByLabelText(t('file.attach'), { selector: 'input' }), file)

describe('the files of a patient (#87, seam 3)', () => {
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
    'in %s: each file with what it is, who attached it and when; axe finds no violation',
    async (language) => {
      setLanguage(language)
      stubPatient({}, meOf({ language }))
      await openFiles()

      const [first, second] = listed()
      expect(first).toHaveTextContent('Reks analiz.pdf')
      expect(first).toHaveTextContent('Tural Quliyev')
      expect(first).toHaveTextContent(
        `${t('file.kind.lab_pdf')} · ${language === 'en' ? '2.4' : '2,4'} ${t('unit.mb')}`,
      )
      expect(second).toHaveTextContent(t('file.unnamed'))
      expect(second).toHaveTextContent(`1 ${t('unit.kb')}`)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await pick(fileOf('şəkil.jpg', 'image/jpeg'))
      expect(await screen.findByRole('dialog', { name: t('file.attach') })).toHaveTextContent('şəkil.jpg')
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )

  it('a photo chosen is attached as one, the same request again after a failure under the same id', async () => {
    const answers: Answer[] = ['offline']
    const asked = stubPatient({ files: [photo], attach: () => answers.pop() as Answer })
    await openFiles()
    const user = userEvent.setup()
    await pick(fileOf('yara.jpg', 'image/jpeg'))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByRole('combobox', { name: t('file.kindTitle') })).toHaveValue('photo')
    await user.click(dialog.getByRole('button', { name: t('action.save') }))
    expect(await dialog.findByText(t('error.save.title'))).toBeInTheDocument()
    await user.selectOptions(dialog.getByRole('combobox'), 'consent_scan')
    await user.click(dialog.getByRole('button', { name: t('action.save') }))

    expect(await screen.findByText(t('toast.file.attached'))).toBeInTheDocument()
    const sent = asked.filter(({ method }) => method === 'PUT')
    expect(sent.map(({ body }) => body)).toEqual([
      { file: expect.any(String), kind: 'photo' },
      { file: expect.any(String), kind: 'consent_scan' },
    ])
    expect(sent[1]?.path).toBe(sent[0]?.path)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(listed().length).toBeGreaterThan(1)
  })

  it('says why a file cannot be attached, without sending it', async () => {
    const asked = stubPatient()
    await openFiles()
    const user = userEvent.setup()
    await pick(fileOf('analiz.docx', 'application/vnd.openxmlformats'))
    const dialog = () => within(screen.getByRole('dialog'))
    expect(dialog().getByText(t('error.file.type.title'))).toBeInTheDocument()
    expect(dialog().queryByRole('button', { name: t('action.save') })).toBeNull()
    await user.click(dialog().getByRole('button', { name: t('action.cancel') }))

    const large = fileOf('video.pdf', 'application/pdf')
    Object.defineProperty(large, 'size', { value: FILE_MAX_BYTES + 1 })
    await pick(large)
    expect(dialog().getByText(t('error.file.size.title'))).toBeInTheDocument()
    expect(
      dialog().getByText(t('error.file.size.body', { size: '20\u00a0MB' }), { normalizer: (text) => text }),
    ).toBeInTheDocument()
    expect(asked.some(({ method }) => method === 'PUT')).toBe(false)
  })

  it('one whose type the browser cannot tell is sent, for the API to read', async () => {
    const asked = stubPatient()
    await openFiles()
    await pick(fileOf('analiz', ''))
    const dialog = within(screen.getByRole('dialog'))
    await userEvent.setup().click(dialog.getByRole('button', { name: t('action.save') }))
    expect(await screen.findByText(t('toast.file.attached'))).toBeInTheDocument()
    expect(asked.filter(({ method }) => method === 'PUT')).toHaveLength(1)
  })

  it('one whose id is taken is sent under another after Refresh', async () => {
    let first = true
    const asked = stubPatient({
      attach: () => {
        if (!first) return Response.json({ files: [lab] })
        first = false
        return problemAnswer(409, 'The id is another file, or one taken off')
      },
    })
    await openFiles()
    const user = userEvent.setup()
    await pick(fileOf('yara.jpg', 'image/jpeg'))
    const dialog = within(screen.getByRole('dialog'))
    await user.click(dialog.getByRole('button', { name: t('action.save') }))
    await user.click(await dialog.findByRole('button', { name: t('error.conflict.button') }))
    await user.click(dialog.getByRole('button', { name: t('action.save') }))
    expect(await screen.findByText(t('toast.file.attached'))).toBeInTheDocument()
    const puts = asked.filter(({ method }) => method === 'PUT')
    expect(puts[1]?.path).not.toBe(puts[0]?.path)
  })

  it('says so too when the first bytes show that the file is something else', async () => {
    stubPatient({ attach: () => problemAnswer(415, 'Not a PDF, a JPEG, a PNG or a WebP') })
    await openFiles()
    await pick(fileOf('saxta.pdf', 'application/pdf'))
    const dialog = within(screen.getByRole('dialog'))
    await userEvent.setup().click(dialog.getByRole('button', { name: t('action.save') }))
    expect(await dialog.findByText(t('error.file.type.title'))).toBeInTheDocument()
    expect(dialog.queryByText(t('error.save.title'))).toBeNull()
  })

  it('opens a file in a new tab by its link, and says so when there is none', async () => {
    let link: () => Answer = () =>
      Response.json({ url: 'http://storage/x?signed', expiresAt: '2026-10-05T06:05:00.000Z' })
    stubPatient({ link: () => link() })
    const replace = vi.fn()
    const close = vi.fn()
    const opened = { opener: window as unknown, location: { replace }, close }
    vi.spyOn(window, 'open').mockImplementation(() => opened as unknown as Window)
    await openFiles()
    const user = userEvent.setup()
    const button = screen.getByRole('button', { name: `${t('file.open')}: Reks analiz.pdf` })
    await user.click(button)
    await waitFor(() => expect(replace).toHaveBeenCalledWith('http://storage/x?signed'))
    expect(opened.opener).toBeNull()

    link = () => problemAnswer(404, 'No such file')
    await user.click(button)
    expect(await screen.findByText(t('error.file.open.title'))).toBeInTheDocument()
    expect(close).toHaveBeenCalled()
  })

  it('one attached by mistake is taken off after asking', async () => {
    const asked = stubPatient()
    await openFiles()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: `${t('confirm.fileRemove.button')}: Reks analiz.pdf` }))
    const dialog = within(screen.getByRole('dialog', { name: t('confirm.fileRemove.title') }))
    expect(dialog.getByText(t('confirm.fileRemove.body', { file: 'Reks analiz.pdf' }))).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: t('confirm.fileRemove.button') }))
    expect(await screen.findByText(t('toast.file.removed'))).toBeInTheDocument()
    expect(asked.some(({ path: to }) => to.endsWith(`${lab.id}/remove`))).toBe(true)
    expect(screen.queryByText('Reks analiz.pdf')).toBeNull()
  })
})
