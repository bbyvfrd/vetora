import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { NewAmendment, NewDiagnosis, Visit, VisitAmendment } from '@vetora/contracts'
import { languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { i18next, setLanguage } from '../i18n'
import { type Answer, axeOptions, meOf, problemAnswer, renderApp, stubApi, violationsOf } from '../test-support'
import { recordOf } from './patient-test-support'
import { visit as draftVisit } from './prescription-test-support'

/** A visit's diagnoses and its amendments on the visit page (#86; spec #83, stories 10 and 11; CR-1), seam 3. */

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const t = i18next.t
const me = meOf()
const note = {
  reasonForVisit: 'Qulağını qaşıyır',
  anamnesis: '',
  examination: '',
  diagnosis: 'Otit',
  treatment: 'Surolan 5 damcı',
  recommendations: '',
}
const draft: Visit = { ...draftVisit, note }
const completed: Visit = { ...draft, status: 'finalised', version: 3, finalisedAt: '2026-10-27T05:35:00.000Z' }
const dose: VisitAmendment = {
  id: '019a3f00-0000-7000-8000-00000000ae01',
  section: 'treatment',
  priorText: 'Surolan 5 damcı',
  newText: 'Surolan 3 damcı',
  reason: 'Doza səhv yazılıb',
  author: { id: '019a3f00-0000-7000-8000-0000000000d2', displayName: 'Rauf Kərimov' },
  amendedAt: '2026-10-28T06:30:00.000Z',
}
const otitis = {
  id: '019a3f00-0000-7000-8000-00000000d1a1',
  text: 'Otitis externa',
  kind: 'working',
  problemId: null,
} as const

type Changes = { diagnosis?: (body: NewDiagnosis) => Answer; amend?: (body: NewAmendment) => Answer }

/** The API the page talks to, the visit as `server.visit` holds it; diagnoses and amendments change it. */
function stubVisit(visit: Visit, who = me, { diagnosis, amend }: Changes = {}) {
  const server = { visit }
  const practice = `/api/p/${me.practice.id}`
  const path = `${practice}/visits/${visit.id}`
  const asked = stubApi(fetchMock, {
    'GET /api/me': () => Response.json(who),
    [`GET ${path}`]: () => Response.json(server.visit),
    [`GET ${path}/observations`]: () => Response.json({ observations: [] }),
    [`GET ${practice}/patients/${visit.patient.id}/files`]: () => Response.json({ files: [] }),
    [`GET ${practice}/documents`]: () => Response.json({ documents: [] }),
    [`GET ${practice}/patients/${visit.patient.id}/last-weight`]: () => Response.json({ lastWeight: null }),
    [`GET ${practice}/patients/${visit.patient.id}`]: () => Response.json(recordOf({ problems: [] })),
    [`GET ${path}/prescriptions`]: () => Response.json({ prescriptions: [] }),
    [`GET ${path}/administrations`]: () => Response.json({ administrations: [] }),
    [`GET ${path}/recheck`]: () => Response.json({ recheck: null }),
    [`GET ${path}/invoice`]: () => Response.json({ invoice: null }),
    [`GET ${practice}/products`]: () => Response.json({ products: [] }),
    [`GET ${practice}/services`]: () => Response.json({ services: [] }),
    [`PUT ${path}/diagnoses/*`]: (body) => {
      const answer = diagnosis?.(body as NewDiagnosis)
      if (answer) return answer
      const added = { id: '019a3f00-0000-7000-8000-00000000d1a2', ...(body as NewDiagnosis) }
      server.visit = { ...server.visit, diagnoses: [...server.visit.diagnoses, added] }
      return Response.json({ diagnoses: server.visit.diagnoses })
    },
    [`POST ${path}/diagnoses/${otitis.id}/remove`]: () => {
      server.visit = { ...server.visit, diagnoses: [] }
      return Response.json({ diagnoses: [] })
    },
    [`PUT ${path}/amendments/*`]: (body) => {
      const answer = amend?.(body as NewAmendment)
      if (answer) return answer
      const added = { ...dose, id: '019a3f00-0000-7000-8000-00000000ae02', ...(body as NewAmendment) }
      server.visit = { ...server.visit, amendments: [...server.visit.amendments, added] }
      return Response.json({ amendments: server.visit.amendments })
    },
  })
  return { asked, server }
}

const open = async () => {
  renderApp(`/visits/${draft.id}`)
  await screen.findByRole('heading', { level: 1, name: draft.patient.name })
}
const card = (name: string) => screen.getByRole('region', { name })
/** What the note says in a section, by its label. */
const reads = (label: string) =>
  within(card(t('visit.note'))).getByText(label, { selector: 'dt' }).nextElementSibling?.textContent
const sent = (asked: { method: string; body: unknown }[]) =>
  asked.filter(({ method }) => method === 'PUT').map(({ body }) => body)

describe("the visit's diagnoses and amendments (#86, seam 3)", () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    setLanguage('az')
    dismissToast()
  })

  it.each(languages)(
    'in %s: a completed visit reads as it was amended, with the history under it; axe finds no violation, the form open too',
    async (language) => {
      setLanguage(language)
      stubVisit({ ...completed, diagnoses: [otitis], amendments: [dose] }, meOf({ language }))
      await open()

      expect(reads(t('amendment.amended', { section: t('visit.section.treatment') }))).toBe('Surolan 3 damcı')
      expect(reads(t('visit.section.diagnosis'))).toBe('Otit')
      const history = within(card(t('amendment.list')))
      const entry = history.getByRole('listitem')
      expect(entry).toHaveTextContent(`${t('amendment.before')}: Surolan 5 damcı`)
      expect(entry).toHaveTextContent('Surolan 3 damcı')
      expect(entry).toHaveTextContent(`${t('amendment.why')}: Doza səhv yazılıb`)
      expect(entry).toHaveTextContent('10:30 · Rauf Kərimov')
      const diagnoses = within(card(t('diagnosis.list')))
      expect(diagnoses.getByRole('listitem')).toHaveTextContent(`Otitis externa${t('diagnosis.kind.working')}`)
      expect(diagnoses.queryByRole('button')).toBeNull()
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await userEvent.setup().click(history.getByRole('button', { name: t('amendment.add') }))
      await screen.findByRole('dialog', { name: t('amendment.add') })
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )

  it('the vet amends a section, starting from what it says now, and says why', async () => {
    const { asked } = stubVisit({ ...completed, amendments: [dose] })
    await open()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: t('amendment.add') }))
    const dialog = within(screen.getByRole('dialog'))
    await user.selectOptions(dialog.getByRole('combobox', { name: t('amendment.section') }), 'treatment')
    const text = dialog.getByRole('textbox', { name: t('amendment.text') })
    expect(text).toHaveValue('Surolan 3 damcı')

    // Nothing changed and no reason: both fields say what is missing, and nothing is sent.
    await user.click(dialog.getByRole('button', { name: t('action.save') }))
    expect(await dialog.findByText(t('field.amendment.unchanged'))).toBeInTheDocument()
    expect(dialog.getByText(t('field.amendment.reason'))).toBeInTheDocument()

    await user.clear(text)
    await user.type(text, 'Surolan 2 damcı')
    await user.type(dialog.getByRole('textbox', { name: t('amendment.reason') }), 'Çəki azdır')
    await user.click(dialog.getByRole('button', { name: t('action.save') }))

    expect(await screen.findByText(t('toast.amendment.saved'))).toBeInTheDocument()
    expect(sent(asked)).toEqual([
      { section: 'treatment', priorText: 'Surolan 3 damcı', newText: 'Surolan 2 damcı', reason: 'Çəki azdır' },
    ])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(reads(t('amendment.amended', { section: t('visit.section.treatment') }))).toBe('Surolan 2 damcı')
    expect(within(card(t('amendment.list'))).getAllByRole('listitem')[0]).toHaveTextContent('Surolan 2 damcı')
  })

  it("a colleague's amendment first: the text typed stays, beside what the note says by now", async () => {
    let first = true
    const { asked, server } = stubVisit(completed, me, {
      amend: () => {
        if (!first) return undefined as never
        first = false
        server.visit = { ...completed, amendments: [dose] }
        return problemAnswer(409, 'The section was amended since it was read')
      },
    })
    await open()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: t('amendment.add') }))
    const dialog = within(screen.getByRole('dialog'))
    await user.selectOptions(dialog.getByRole('combobox', { name: t('amendment.section') }), 'treatment')
    const text = dialog.getByRole('textbox', { name: t('amendment.text') })
    await user.clear(text)
    await user.type(text, 'Surolan 1 damcı')
    await user.type(dialog.getByRole('textbox', { name: t('amendment.reason') }), 'Səhv')
    await user.click(dialog.getByRole('button', { name: t('action.save') }))

    await user.click(await dialog.findByRole('button', { name: t('error.conflict.button') }))
    await waitFor(() =>
      expect(dialog.getByText(t('amendment.now')).nextElementSibling).toHaveTextContent('Surolan 3 damcı'),
    )
    expect(text).toHaveValue('Surolan 1 damcı')
    await user.click(dialog.getByRole('button', { name: t('action.save') }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((sent(asked) as NewAmendment[]).map(({ priorText }) => priorText)).toEqual([
      'Surolan 5 damcı',
      'Surolan 3 damcı',
    ])
  })

  it('an amendment whose answer was lost: after Refresh, what was typed since is saved as another one', async () => {
    let tries = 0
    const { asked, server } = stubVisit(completed, me, {
      amend: () => {
        tries += 1
        if (tries === 1) {
          server.visit = { ...completed, amendments: [dose] }
          return 'offline'
        }
        return tries === 2 ? problemAnswer(409, 'The id is another amendment') : (undefined as never)
      },
    })
    await open()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: t('amendment.add') }))
    const dialog = within(screen.getByRole('dialog'))
    const save = () => user.click(dialog.getByRole('button', { name: t('action.save') }))
    await user.selectOptions(dialog.getByRole('combobox', { name: t('amendment.section') }), 'treatment')
    const text = dialog.getByRole('textbox', { name: t('amendment.text') })
    await user.clear(text)
    await user.type(text, 'Surolan 3 damcı')
    await user.type(dialog.getByRole('textbox', { name: t('amendment.reason') }), 'Səhv')
    await save()
    expect(await dialog.findByText(t('error.save.title'))).toBeInTheDocument()
    await user.type(text, ', 7 gün')
    await save()
    await user.click(await dialog.findByRole('button', { name: t('error.conflict.button') }))
    await waitFor(() => expect(dialog.queryByText(t('error.conflict.title'))).toBeNull())
    await save()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const puts = asked.filter(({ method }) => method === 'PUT')
    expect(puts[1]?.path).toBe(puts[0]?.path)
    expect(puts[2]?.path).not.toBe(puts[0]?.path)
    expect(puts[2]?.body).toMatchObject({ priorText: 'Surolan 3 damcı', newText: 'Surolan 3 damcı, 7 gün' })
  })

  it('an addition belongs to no section: it starts empty and shows no earlier text', async () => {
    const { asked } = stubVisit(completed)
    await open()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: t('amendment.add') }))
    const dialog = within(screen.getByRole('dialog'))
    await user.selectOptions(dialog.getByRole('combobox', { name: t('amendment.section') }), 'other')
    expect(dialog.queryByText(t('amendment.now'))).toBeNull()
    await user.type(dialog.getByRole('textbox', { name: t('amendment.reason') }), 'Zəng')
    await user.click(dialog.getByRole('button', { name: t('action.save') }))
    expect(await dialog.findByText(t('field.amendment.blank'))).toBeInTheDocument()
    await user.type(dialog.getByRole('textbox', { name: t('amendment.text') }), 'Sahibi zəng etdi')
    await user.click(dialog.getByRole('button', { name: t('action.save') }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent(asked)).toEqual([{ section: 'other', priorText: '', newText: 'Sahibi zəng etdi', reason: 'Zəng' }])
    expect(within(card(t('amendment.list'))).getByRole('listitem')).not.toHaveTextContent(t('amendment.before'))
  })

  it('a completed visit with listed diagnoses does not say that none was recorded', async () => {
    stubVisit({ ...completed, note: { ...note, diagnosis: '' }, diagnoses: [otitis] })
    await open()
    expect(within(card(t('visit.note'))).queryByText(t('visit.section.diagnosis'))).toBeNull()
    // Who corrects one is shown what the list says.
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: t('amendment.add') }))
    const dialog = within(screen.getByRole('dialog'))
    await user.selectOptions(dialog.getByRole('combobox', { name: t('amendment.section') }), 'diagnosis')
    expect(dialog.getByText(t('amendment.now')).parentElement).toHaveTextContent(`${t('amendment.now')}Otitis externa`)
    expect(dialog.queryByText(t('visit.notRecorded'))).toBeNull()
  })

  it('only a vet amends; the others read what was amended, and a draft has nothing to amend', async () => {
    stubVisit({ ...completed, amendments: [dose] }, meOf({ practice: { ...me.practice, roles: ['receptionist'] } }))
    await open()
    expect(within(card(t('amendment.list'))).getByRole('listitem')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t('amendment.add') })).toBeNull()
  })

  it('a diagnosis is added to a draft, put on the problem list, and taken off again', async () => {
    const { asked } = stubVisit({ ...draft, diagnoses: [otitis] })
    await open()
    expect(screen.queryByRole('region', { name: t('amendment.list') })).toBeNull()
    const user = userEvent.setup()
    const diagnoses = within(card(t('diagnosis.list')))
    await user.click(diagnoses.getByRole('button', { name: t('diagnosis.add') }))
    const dialog = within(screen.getByRole('dialog'))
    await user.click(dialog.getByRole('button', { name: t('action.save') }))
    expect(await dialog.findByText(t('field.diagnosis'))).toBeInTheDocument()
    await user.type(dialog.getByRole('textbox', { name: t('visit.section.diagnosis') }), 'Dermatit')
    await user.click(dialog.getByRole('radio', { name: t('diagnosis.kind.definitive') }))
    await user.click(dialog.getByRole('checkbox', { name: t('diagnosis.toProblems') }))
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    await user.click(dialog.getByRole('button', { name: t('action.save') }))

    expect(await screen.findByText(t('toast.diagnosis.added'))).toBeInTheDocument()
    expect(sent(asked)).toEqual([{ text: 'Dermatit', kind: 'definitive', problemId: expect.any(String) }])
    expect(diagnoses.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('Otitis externa'),
      expect.stringContaining(`Dermatit${t('diagnosis.kind.definitive')}`),
    ])
    await user.click(diagnoses.getByRole('button', { name: `${t('action.remove')}: Otitis externa` }))
    await waitFor(() => expect(diagnoses.queryByRole('listitem')).toBeNull())
    // Its button is gone: the list has the focus, not the page.
    expect(card(t('diagnosis.list'))).toContainElement(document.activeElement as HTMLElement)
  })

  it('a diagnosis whose id is taken: Refresh keeps what was typed, and it is saved as another one', async () => {
    let first = true
    const { asked } = stubVisit(draft, me, {
      diagnosis: () => {
        if (!first) return undefined as never
        first = false
        return problemAnswer(409, 'The id is another diagnosis')
      },
    })
    await open()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: t('diagnosis.add') }))
    const dialog = within(screen.getByRole('dialog'))
    await user.type(dialog.getByRole('textbox', { name: t('visit.section.diagnosis') }), 'Dermatit')
    await user.click(dialog.getByRole('checkbox', { name: t('diagnosis.toProblems') }))
    await user.click(dialog.getByRole('button', { name: t('action.save') }))
    await user.click(await dialog.findByRole('button', { name: t('error.conflict.button') }))
    await user.click(dialog.getByRole('button', { name: t('action.save') }))
    expect(await screen.findByText(t('toast.diagnosis.added'))).toBeInTheDocument()
    const puts = asked.filter(({ method }) => method === 'PUT')
    expect(puts[1]?.path).not.toBe(puts[0]?.path)
    const [tried, saved] = puts.map(({ body }) => body as NewDiagnosis)
    expect(saved).toMatchObject({ text: 'Dermatit', problemId: expect.any(String) })
    expect(saved?.problemId).not.toBe(tried?.problemId)
  })
})
