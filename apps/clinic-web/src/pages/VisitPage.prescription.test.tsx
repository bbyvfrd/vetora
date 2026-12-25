import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import type { Me, NewPrescriptionLine, Prescription, Products, Visit } from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { type Answer, axeOptions, meOf, problemAnswer, renderApp, stubApi, violationsOf } from '../test-support'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

/** What stands between a number and its noun or unit (formats.md, Units). */
const NBSP = '\u00a0'
const me = meOf()
const practicePath = `/api/p/${me.practice.id}`
const visitId = '019a3f00-0000-7000-8000-0000000000f1'
const visitPath = `${practicePath}/visits/${visitId}`

/** The person as one with another role at the practice. */
const as = (role: Me['practice']['roles'][number], language: Language = 'az') =>
  meOf({ language, practice: { ...me.practice, roles: [role] } })

/** A draft visit of Şəkər, started by Leyla at 09:05 in Baku. */
const visit: Visit = {
  id: visitId,
  status: 'draft',
  version: 1,
  startedAt: '2026-10-27T05:05:00.000Z',
  finalisedAt: null,
  veterinarian: { id: me.id, displayName: 'Leyla Həsənova' },
  patient: {
    id: '019a3f00-0000-7000-8000-0000000000e1',
    name: 'Şəkər',
    species: { az: 'Pişik', ru: 'Кошка', en: 'Cat' },
    breed: null,
    sex: 'female',
    isNeutered: true,
    birthDate: '2022-03-01',
    birthDateIsEstimate: false,
  },
  owner: {
    id: '019a3f00-0000-7000-8000-00000000c1e1',
    firstName: 'Aysel',
    lastName: 'Məmmədova',
    patronymic: null,
    phone: null,
    balance: null,
  },
  note: { reasonForVisit: '', anamnesis: '', examination: '', diagnosis: '', treatment: '', recommendations: '' },
}

/** A tablet, an eye drop sold in bottles of 5 ml, and gauze, which nobody prescribes. */
const products: Products['products'] = [
  {
    id: '019a3f00-0000-7000-8000-0000000007a1',
    names: { az: 'Amoksisillin', ru: 'Амоксициллин', en: 'Amoxicillin' },
    kind: 'drug',
    stockUnit: 'tablet',
    packSize: null,
    strength: '250 mg',
  },
  {
    id: '019a3f00-0000-7000-8000-0000000007a2',
    names: { az: 'Göz damcısı', ru: 'Глазные капли', en: 'Eye drops' },
    kind: 'drug',
    stockUnit: 'ml',
    packSize: 5,
    strength: null,
  },
  {
    id: '019a3f00-0000-7000-8000-0000000007a3',
    names: { az: 'Tənzif', ru: 'Марля', en: 'Gauze' },
    kind: 'consumable',
    stockUnit: 'piece',
    packSize: null,
    strength: null,
  },
]

/** The card's words in each language (the design system glossary and messages, through packages/i18n). */
const words = {
  az: {
    title: 'Resept',
    numbered: (n: number) => `Resept ${n}`,
    draft: 'Qaralama',
    issuedLine: 'Rəsmiləşdirilib · 27 oktyabr 2026 · Leyla Həsənova',
    cancelledLine: 'Ləğv edilib · 27 oktyabr 2026 · səhv doza',
    none: 'Resept yoxdur',
    noLines: 'Hələ dərman əlavə edilməyib',
    search: 'Dərman əlavə et',
    typed: ['amok', 'göz'],
    names: ['Amoksisillin 250 mg', 'Göz damcısı'],
    fields: ['Doza', 'Yeridilmə yolu', 'Tezlik', 'Gün sayı', 'Miqdar', 'Qeyd'],
    oral: 'Ağızdan',
    eye: 'Gözə',
    twice: 'Gündə 2 dəfə',
    once: 'Bir dəfə',
    pharmacy: 'Aptekdən alınır',
    clinic: 'Klinikadan verilir',
    add: 'Əlavə et',
    edit: 'Redaktə et',
    remove: 'Çıxar',
    save: 'Yadda saxla',
    columns: ['Dərman', 'İstifadə qaydası', 'Miqdar', 'Təminat'],
    withFood: 'yeməklə',
    first: [
      `1${NBSP}tablet · Ağızdan · Gündə 2 dəfə · 7${NBSP}gün · yeməklə`,
      `1${NBSP}tablet · Ağızdan · Gündə 2 dəfə · 10${NBSP}gün · yeməklə`,
    ],
    quantities: [`14${NBSP}tablet`, `20${NBSP}tablet`],
    second: `0,1${NBSP}ml · Gözə · Bir dəfə`,
    issue: 'Resepti rəsmiləşdir',
    issued: 'Resept rəsmiləşdirildi',
    cancel: 'Resepti ləğv et',
    reason: 'Ləğv səbəbi',
    enterReason: 'Ləğv səbəbini daxil edin',
    cancelled: 'Resept ləğv edildi',
    another: 'Yeni resept',
  },
  ru: {
    title: 'Рецепт',
    numbered: (n: number) => `Рецепт ${n}`,
    draft: 'Черновик',
    issuedLine: 'Выписан · 27 октября 2026 · Leyla Həsənova',
    cancelledLine: 'Отменён · 27 октября 2026 · səhv doza',
    none: 'Рецептов нет',
    noLines: 'Препараты ещё не добавлены',
    search: 'Добавить препарат',
    typed: ['амок', 'глаз'],
    names: ['Амоксициллин 250 mg', 'Глазные капли'],
    fields: ['Доза', 'Путь введения', 'Частота', 'Количество дней', 'Количество', 'Заметка'],
    oral: 'Внутрь',
    eye: 'В глаз',
    twice: '2 раза в день',
    once: 'Однократно',
    pharmacy: 'Купить в аптеке',
    clinic: 'Выдаёт клиника',
    add: 'Добавить',
    edit: 'Изменить',
    remove: 'Убрать',
    save: 'Сохранить',
    columns: ['Препарат', 'Способ применения', 'Количество', 'Обеспечение'],
    withFood: 'с едой',
    first: [
      `1${NBSP}таблетка · Внутрь · 2 раза в день · 7${NBSP}дней · с едой`,
      `1${NBSP}таблетка · Внутрь · 2 раза в день · 10${NBSP}дней · с едой`,
    ],
    quantities: [`14${NBSP}таблеток`, `20${NBSP}таблеток`],
    second: `0,1${NBSP}мл · В глаз · Однократно`,
    issue: 'Выписать рецепт',
    issued: 'Рецепт выписан',
    cancel: 'Отменить рецепт',
    reason: 'Причина отмены',
    enterReason: 'Введите причину отмены',
    cancelled: 'Рецепт отменён',
    another: 'Новый рецепт',
  },
  en: {
    title: 'Prescription',
    numbered: (n: number) => `Prescription ${n}`,
    draft: 'Draft',
    issuedLine: 'Issued · 27 October 2026 · Leyla Həsənova',
    cancelledLine: 'Cancelled · 27 October 2026 · səhv doza',
    none: 'No prescriptions',
    noLines: 'No medications added yet',
    search: 'Add a medication',
    typed: ['amox', 'eye'],
    names: ['Amoxicillin 250 mg', 'Eye drops'],
    fields: ['Dose', 'Route', 'Frequency', 'Days', 'Quantity', 'Note'],
    oral: 'By mouth',
    eye: 'Into the eye',
    twice: 'Twice a day',
    once: 'Once',
    pharmacy: 'To buy at a pharmacy',
    clinic: 'Supplied by the clinic',
    add: 'Add',
    edit: 'Edit',
    remove: 'Remove',
    save: 'Save',
    columns: ['Medication', 'Directions', 'Quantity', 'Supply'],
    withFood: 'with food',
    first: [
      `1${NBSP}tablet · By mouth · Twice a day · 7${NBSP}days · with food`,
      `1${NBSP}tablet · By mouth · Twice a day · 10${NBSP}days · with food`,
    ],
    quantities: [`14${NBSP}tablets`, `20${NBSP}tablets`],
    second: `0.1${NBSP}ml · Into the eye · Once`,
    issue: 'Issue prescription',
    issued: 'Prescription issued',
    cancel: 'Cancel prescription',
    reason: 'Reason for cancelling',
    enterReason: 'Enter the reason for cancelling',
    cancelled: 'Prescription cancelled',
    another: 'New prescription',
  },
} as const satisfies Record<Language, unknown>

type Line = Prescription['lines'][number]

const lineOf = (id: string, { productId, ...directions }: NewPrescriptionLine): Line => {
  const product = products.find((item) => item.id === productId)
  if (!product) throw new Error('no such product')
  return { id, productId, names: product.names, strength: product.strength, unit: product.stockUnit, ...directions }
}

/** Amoxicillin, one tablet twice a day for 7 days with food: 14 tablets from the clinic. */
const amoxicillin = lineOf('019a3f00-0000-7000-8000-0000000009b1', {
  productId: products[0]?.id as string,
  dose: 1,
  route: 'oral',
  frequency: 'twice_a_day',
  days: 7,
  quantity: 14,
  note: 'yeməklə',
  suppliedByClinic: true,
})

const prescriptionOf = (overrides: Partial<Prescription> = {}): Prescription => ({
  id: '019a3f00-0000-7000-8000-0000000009a1',
  visitId,
  status: 'draft',
  version: 1,
  prescriber: { id: me.id, displayName: 'Leyla Həsənova' },
  issuedAt: null,
  cancelledAt: null,
  cancelReason: null,
  lines: [amoxicillin],
  ...overrides,
})
const issuedOf = () => prescriptionOf({ status: 'issued', version: 2, issuedAt: '2026-10-27T05:30:00.000Z' })

/**
 * A fake of the prescription routes, enough to answer the card as the API would: the draft created with its line,
 * lines added, changed and removed, the prescription issued and cancelled, each against the version in If-Match (412
 * when stale) and each answering the prescription as it then stands.
 */
function stubPrescriptionApi(prescriptions: Prescription[] = [], who: Me = me) {
  const server = {
    prescriptions,
    /** An answer given in place of the next changes, while set. */
    refuse: undefined as (() => Answer) | undefined,
    /** The next changes are stored, and their answers lost on the way. */
    loseAnswers: false,
    cancelVisit: (): Answer => Response.json({ ...visit, status: 'discarded' }),
  }
  stubApi(fetchMock, {
    'GET /api/me': () => Response.json(who),
    [`GET ${practicePath}/visits`]: () => Response.json({ day: '2026-10-27', visits: [] }),
    [`GET ${visitPath}`]: () => Response.json(visit),
    [`GET ${visitPath}/observations`]: () => Response.json({ observations: [] }),
    [`GET ${practicePath}/patients/${visit.patient.id}/last-weight`]: () => Response.json({ lastWeight: null }),
    [`GET ${visitPath}/invoice`]: () => Response.json({ invoice: null }),
    [`GET ${practicePath}/services`]: () => Response.json({ services: [] }),
    [`GET ${visitPath}/prescriptions`]: () => Response.json({ prescriptions: server.prescriptions }),
    [`GET ${practicePath}/products`]: () => Response.json({ products }),
    [`POST ${visitPath}/cancel`]: () => server.cancelVisit(),
  })
  const routed = fetchMock.getMockImplementation()
  if (!routed) throw new Error('stubApi answers through the mock implementation')
  const stored = (after: Prescription) => {
    if (server.loseAnswers) throw new TypeError('Failed to fetch')
    return Response.json(after)
  }
  /** A line already there: a retry when it is the same, refused when it is not. */
  const retried = (on: Prescription, lineId: string, line: NewPrescriptionLine) =>
    JSON.stringify(on.lines.find((item) => item.id === lineId)) === JSON.stringify(lineOf(lineId, line))
      ? stored(on)
      : problemAnswer(409, 'The line id is already a line')
  const asked: { path: string; ifMatch: string | null; body: unknown }[] = []
  fetchMock.mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(String(input), init)
    const path = new URL(request.url).pathname
    const root = `${practicePath}/prescriptions/`
    if (!path.startsWith(root)) return routed(input, init)
    const text = await request.text()
    const body = text ? JSON.parse(text) : undefined
    const ifMatch = request.headers.get('if-match')
    asked.push({ path: path.slice(root.length).replace(/[0-9a-f-]{36}/g, '*'), ifMatch, body })
    if (server.refuse) {
      const refused = server.refuse()
      if (refused === 'offline') throw new TypeError('Failed to fetch')
      return refused
    }
    const [id, ...rest] = path.slice(root.length).split('/')
    const before = server.prescriptions.find((item) => item.id === id)
    if (!before) {
      const { id: lineId, ...line } = body.line
      const created = prescriptionOf({ id, lines: [lineOf(lineId, line)] })
      server.prescriptions = [...server.prescriptions, created]
      return stored(created)
    }
    if (rest.length === 0) return retried(before, body.line.id, (({ id: _, ...line }) => line)(body.line))
    if (rest.length === 2 && before.lines.some((line) => line.id === rest[1]))
      return retried(before, rest[1] as string, body)
    if (ifMatch !== `"${before.version}"`) return problemAnswer(412, 'The prescription changed since it was read')
    const after = { ...before, version: before.version + 1 }
    const [part, lineId, verb] = rest
    if (part === 'issue') Object.assign(after, { status: 'issued', issuedAt: '2026-10-27T05:30:00.000Z' })
    else if (part === 'cancel')
      Object.assign(after, {
        status: 'cancelled',
        cancelledAt: '2026-10-27T05:40:00.000Z',
        cancelReason: body.reason,
      })
    else if (verb === 'remove') after.lines = before.lines.filter((line) => line.id !== lineId)
    else if (verb === 'directions')
      after.lines = before.lines.map((line) => (line.id === lineId ? { ...line, ...body } : line))
    else after.lines = [...before.lines, lineOf(lineId as string, body)]
    server.prescriptions = server.prescriptions.map((item) => (item.id === id ? after : item))
    return stored(after)
  })
  return { server, asked }
}

/** A card, once it has loaded: the region its title names, holding the table (the loading card has none). */
const card = (title: string) =>
  waitFor(() => {
    const region = screen.getByRole('region', { name: title })
    within(region).getByRole('table')
    return region
  })

/** The table's lines as a person reads them: medication, directions, quantity, supply. */
const linesOf = (region: HTMLElement) =>
  within(region)
    .getAllByRole('row')
    .filter((row) => row.parentElement?.tagName === 'TBODY' && !row.classList.contains('vt-table-empty'))
    .map((row) =>
      within(row)
        .getAllByRole('cell')
        .slice(0, 4)
        .map((cell) => cell.textContent),
    )

/** Choose a medication in the card's search, which opens its form. */
async function choose(user: UserEvent, region: HTMLElement, search: string, typed: string, name: string) {
  await user.type(within(region).getByRole('combobox', { name: search }), typed)
  await user.click(await screen.findByRole('option', { name: new RegExp(name) }))
  return within(region).findByRole('form', { name })
}

/** The person comes back to the page, which reads what it shows again. */
const comeBack = () => act(() => void window.dispatchEvent(new Event('visibilitychange')))

const conflict = 'Siz redaktə edərkən başqa əməkdaş dəyişiklik edib'

const violations = async () => violationsOf(await axe(document.body, axeOptions))

describe('the Prescription card on the visit page (#43, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    setLanguage('az')
    dismissToast()
  })

  it.each(languages)(
    'in %s, a vet adds a medication with the quantity suggested, edits it, adds and removes a second, issues, cancels with a reason and starts another; axe finds no violation',
    async (language) => {
      const { asked } = stubPrescriptionApi([], meOf({ language }))
      setLanguage(language)
      const user = userEvent.setup()
      renderApp(`/visits/${visitId}`)
      const w = words[language]
      const [dose, route, frequency, days, quantity, note] = w.fields

      const region = await card(w.title)
      expect(within(region).getByText(w.noLines)).toBeInTheDocument()
      expect(within(region).queryByRole('button', { name: w.issue })).toBeNull()

      // One tablet by mouth twice a day for 7 days, with food: the quantity suggests 14.
      let form = await choose(user, region, w.search, w.typed[0], w.names[0])
      const field = (name: string) => within(form).getByRole('textbox', { name: new RegExp(`^${name}( \\*)?$`) })
      expect(field(dose)).toHaveFocus()
      await user.type(field(dose), '1')
      await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(route) }), w.oral)
      await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(frequency) }), w.twice)
      await user.type(field(days), '7')
      expect(field(quantity)).toHaveValue('14')
      await user.type(field(note), w.withFood)
      expect(await violations()).toEqual([])
      await user.click(within(form).getByRole('button', { name: w.add }))
      await waitFor(() => expect(linesOf(region)).toEqual([[w.names[0], w.first[0], w.quantities[0], w.clinic]]))
      expect(within(region).getByText(w.draft)).toBeInTheDocument()
      expect(
        within(region)
          .getAllByRole('columnheader')
          .slice(0, 4)
          .map((cell) => cell.textContent),
      ).toEqual(w.columns)
      // The focus is back in the search, ready for the next one.
      await waitFor(() => expect(within(region).getByRole('combobox', { name: w.search })).toHaveFocus())

      // Edited to 10 days: the quantity follows.
      await user.click(within(region).getByRole('button', { name: `${w.edit}: ${w.names[0]}` }))
      form = await within(region).findByRole('form', { name: w.names[0] })
      expect(within(region).getByRole('button', { name: w.issue })).toBeDisabled()
      await user.clear(field(days))
      await user.type(field(days), '10')
      expect(field(quantity)).toHaveValue('20')
      await user.click(within(form).getByRole('button', { name: w.save }))
      await waitFor(() => expect(linesOf(region)).toEqual([[w.names[0], w.first[1], w.quantities[1], w.clinic]]))

      // A drop to buy at a pharmacy, once, so no days are asked; a whole bottle is suggested. Then removed.
      form = await choose(user, region, w.search, w.typed[1], w.names[1])
      await user.type(field(dose), language === 'en' ? '0.1' : '0,1')
      await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(route) }), w.eye)
      await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(frequency) }), w.once)
      expect(within(form).queryByRole('textbox', { name: new RegExp(`^${days}( \\*)?$`) })).toBeNull()
      expect(field(quantity)).toHaveValue('5')
      await user.click(within(form).getByRole('radio', { name: w.pharmacy }))
      await user.click(within(form).getByRole('button', { name: w.add }))
      await waitFor(() => expect(linesOf(region)).toHaveLength(2))
      expect(linesOf(region)[1]).toEqual([
        w.names[1],
        w.second,
        `5${NBSP}${language === 'ru' ? 'мл' : 'ml'}`,
        w.pharmacy,
      ])
      expect(await violations()).toEqual([])
      await user.click(within(region).getByRole('button', { name: `${w.remove}: ${w.names[1]}` }))
      await waitFor(() => expect(linesOf(region)).toHaveLength(1))

      // Issued: read only but for Cancel prescription and New prescription.
      await user.click(within(region).getByRole('button', { name: w.issue }))
      expect(await screen.findByText(w.issued)).toBeInTheDocument()
      const issued = await card(w.title)
      await waitFor(() => expect(screen.getByRole('group', { name: w.title })).toHaveFocus())
      expect(within(issued).getByText(w.issuedLine)).toBeInTheDocument()
      expect(within(issued).queryByRole('combobox')).toBeNull()
      expect(
        within(issued)
          .getAllByRole('button')
          .map((button) => button.textContent),
      ).toEqual([w.cancel, w.another])

      // Cancelled with a reason; without one the dialog says so and sends nothing.
      await user.click(within(issued).getByRole('button', { name: w.cancel }))
      const dialog = await screen.findByRole('dialog')
      const sent = asked.length
      await user.click(within(dialog).getByRole('button', { name: w.cancel }))
      expect(within(dialog).getByText(w.enterReason)).toBeInTheDocument()
      expect(asked).toHaveLength(sent)
      await user.type(within(dialog).getByRole('textbox', { name: new RegExp(w.reason) }), 'səhv doza')
      expect(await violations()).toEqual([])
      await user.click(within(dialog).getByRole('button', { name: w.cancel }))
      expect(await screen.findByText(w.cancelled)).toBeInTheDocument()
      const cancelled = await card(w.title)
      await waitFor(() => expect(screen.getByRole('group', { name: w.title })).toHaveFocus())
      expect(within(cancelled).getByText(w.cancelledLine)).toBeInTheDocument()
      expect(within(cancelled).queryByRole('button', { name: w.cancel })).toBeNull()

      // Another: the two are numbered, and the first keeps nothing to press.
      await user.click(within(cancelled).getByRole('button', { name: w.another }))
      const second = await card(w.numbered(2))
      expect(within(second).getByRole('combobox', { name: w.search })).toHaveFocus()
      expect(within(await card(w.numbered(1))).queryByRole('button')).toBeNull()
      expect(await violations()).toEqual([])

      // Each change was made against the version the one before it answered.
      expect(asked.map((request) => [request.path, request.ifMatch])).toEqual([
        ['*', null],
        ['*/lines/*/directions', '"1"'],
        ['*/lines/*', '"2"'],
        ['*/lines/*/remove', '"3"'],
        ['*/issue', '"4"'],
        ['*/cancel', '"5"'],
      ])
    },
    20_000,
  )

  it.each(languages)('in %s, a receptionist reads the prescriptions with nothing to press', async (language) => {
    const cancelled = prescriptionOf({
      status: 'cancelled',
      cancelledAt: '2026-10-27T05:40:00.000Z',
      cancelReason: 'səhv doza',
    })
    const draft = prescriptionOf({ id: '019a3f00-0000-7000-8000-0000000009a2' })
    const { asked } = stubPrescriptionApi([cancelled, draft], as('receptionist', language))
    setLanguage(language)
    renderApp(`/visits/${visitId}`)
    const w = words[language]

    const first = await card(w.numbered(1))
    expect(within(first).getByText(w.cancelledLine)).toBeInTheDocument()
    const second = await card(w.numbered(2))
    expect(within(second).getByText(w.draft)).toBeInTheDocument()
    for (const region of [first, second]) {
      expect(linesOf(region)).toEqual([
        [w.names[0], w.first[0].replace(w.withFood, 'yeməklə'), w.quantities[0], w.clinic],
      ])
      expect(within(region).queryByRole('button')).toBeNull()
      expect(within(region).queryByRole('combobox')).toBeNull()
    }
    expect(asked).toEqual([])
    expect(await violations()).toEqual([])
  })

  it('an assistant on a visit without one reads that there is none', async () => {
    stubPrescriptionApi([], as('assistant'))
    renderApp(`/visits/${visitId}`)
    const region = await card(words.az.title)
    expect(within(region).getByText(words.az.none)).toBeInTheDocument()
    expect(within(region).queryByRole('combobox')).toBeNull()
  })

  it('the search finds a drug by any of its three names, and only drugs', async () => {
    stubPrescriptionApi()
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    const search = within(await card('Resept')).getByRole('combobox', { name: words.az.search })
    for (const typed of ['амок', 'amox', 'amok']) {
      await user.clear(search)
      await user.type(search, typed)
      const found = await screen.findAllByRole('option')
      expect(found, typed).toHaveLength(1)
      expect(found[0], typed).toHaveTextContent('Amoksisillin 250 mgАмоксициллин · Amoxicillin')
    }
    await user.clear(search)
    await user.type(search, 'gauze')
    expect(await screen.findByText('Nəticə tapılmadı')).toBeInTheDocument()
  })

  it('a form sent empty says what to enter under each field; a quantity the vet typed is kept', async () => {
    const { asked } = stubPrescriptionApi()
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    const region = await card('Resept')
    const form = await choose(user, region, words.az.search, 'amok', words.az.names[0])
    await user.click(within(form).getByRole('button', { name: words.az.add }))
    for (const error of [
      'Dozanı daxil edin, məsələn 0,5',
      'Yeridilmə yolunu seçin',
      'Tezliyi seçin',
      '1–365 arasında gün sayı daxil edin',
      'Miqdarı daxil edin, məsələn 14',
    ]) {
      expect(await within(form).findByText(error)).toBeInTheDocument()
    }
    expect(asked).toEqual([])

    await user.type(within(form).getByRole('textbox', { name: /^Miqdar/ }), '30')
    await user.type(within(form).getByRole('textbox', { name: /^Doza/ }), '1')
    await user.selectOptions(within(form).getByRole('combobox', { name: /Tezlik/ }), 'Gündə 1 dəfə')
    await user.type(within(form).getByRole('textbox', { name: /^Gün sayı/ }), '5')
    expect(within(form).getByRole('textbox', { name: /^Miqdar/ })).toHaveValue('30')
  })

  it.each(languages)(
    'in %s, a quantity in the thousands is suggested, saved and changed as it is',
    async (language) => {
      const { asked } = stubPrescriptionApi([], meOf({ language }))
      setLanguage(language)
      const user = userEvent.setup()
      renderApp(`/visits/${visitId}`)
      const w = words[language]
      const [dose, route, frequency, days, quantity] = w.fields
      const region = await card(w.title)
      const form = await choose(user, region, w.search, w.typed[0], w.names[0])
      const field = (inside: HTMLElement, name: string | undefined) =>
        within(inside).getByRole('textbox', { name: new RegExp(`^${name}( \\*)?$`) })
      await user.type(field(form, dose), '20')
      await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(`${route}`) }), w.oral)
      await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(`${frequency}`) }), w.twice)
      await user.type(field(form, days), '30')
      await user.click(within(form).getByRole('button', { name: w.add }))
      await waitFor(() => expect(linesOf(region)).toHaveLength(1))
      expect(asked[0]?.body).toMatchObject({ line: { dose: 20, days: 30, quantity: 1200 } })

      await user.click(within(region).getByRole('button', { name: new RegExp(`^${w.edit}`) }))
      const change = await within(region).findByRole('form')
      expect(field(change, quantity)).toHaveValue(language === 'en' ? '1,200' : `1${NBSP}200`)
      await user.click(within(change).getByRole('button', { name: w.save }))
      await waitFor(() => expect(asked).toHaveLength(2))
      expect(asked[1]?.body).toMatchObject({ quantity: 1200 })
    },
  )

  it('a failed add keeps the form as typed, and trying again sends the same ids', async () => {
    const { server, asked } = stubPrescriptionApi()
    server.refuse = () => 'offline'
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    const region = await card('Resept')
    const form = await choose(user, region, words.az.search, 'amok', words.az.names[0])
    await user.type(within(form).getByRole('textbox', { name: /^Doza/ }), '0,5')
    await user.selectOptions(within(form).getByRole('combobox', { name: /Yeridilmə/ }), 'Ağızdan')
    await user.selectOptions(within(form).getByRole('combobox', { name: /Tezlik/ }), 'Gündə 1 dəfə')
    await user.type(within(form).getByRole('textbox', { name: /^Gün sayı/ }), '5')
    await user.click(within(form).getByRole('button', { name: words.az.add }))
    expect(await screen.findByText('Dəyişiklikləri yadda saxlamaq mümkün olmadı')).toBeInTheDocument()

    server.refuse = undefined
    await user.click(within(form).getByRole('button', { name: words.az.add }))
    await waitFor(() => expect(linesOf(region)).toHaveLength(1))
    expect(screen.queryByText('Dəyişiklikləri yadda saxlamaq mümkün olmadı')).toBeNull()
    expect(asked[1]?.body).toEqual(asked[0]?.body)
    expect(asked[0]?.body).toMatchObject({ visitId, line: { dose: 0.5, days: 5, quantity: 3, suppliedByClinic: true } })
  })

  it('a line corrected after its answer was lost is never taken for saved: Refresh, then the correction goes through', async () => {
    const { server } = stubPrescriptionApi()
    server.loseAnswers = true
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    const region = await card('Resept')
    const form = await choose(user, region, words.az.search, 'amok', words.az.names[0])
    const dose = within(form).getByRole('textbox', { name: /^Doza/ })
    await user.type(dose, '5')
    await user.selectOptions(within(form).getByRole('combobox', { name: /Yeridilmə/ }), 'Ağızdan')
    await user.selectOptions(within(form).getByRole('combobox', { name: /Tezlik/ }), 'Gündə 1 dəfə')
    await user.type(within(form).getByRole('textbox', { name: /^Gün sayı/ }), '4')
    await user.click(within(form).getByRole('button', { name: words.az.add }))
    expect(await screen.findByText('Dəyişiklikləri yadda saxlamaq mümkün olmadı')).toBeInTheDocument()

    server.loseAnswers = false
    await user.clear(dose)
    await user.type(dose, '0,5')
    await user.click(within(form).getByRole('button', { name: words.az.add }))
    expect(await screen.findByText(conflict)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Yenilə' }))
    await waitFor(() => expect(screen.queryByText(conflict)).toBeNull())
    expect(dose).toHaveValue('0,5')
    await user.click(within(form).getByRole('button', { name: words.az.add }))
    await waitFor(() => expect(within(region).queryByRole('form')).toBeNull())
    expect(server.prescriptions).toMatchObject([{ lines: [{ dose: 0.5, quantity: 2 }] }])
  })

  it('a line a colleague changed under the open form is not written over until the vet has seen it', async () => {
    const { server, asked } = stubPrescriptionApi([prescriptionOf()])
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    const region = await card('Resept')
    await user.click(within(region).getByRole('button', { name: `Redaktə et: ${words.az.names[0]}` }))
    const form = await within(region).findByRole('form')
    const note = within(form).getByRole('textbox', { name: /^Qeyd/ })
    await user.clear(note)
    await user.type(note, 'səhər')

    // Another line leaves the form alone; the same one does not.
    const other = { ...amoxicillin, id: '019a3f00-0000-7000-8000-0000000009b2' }
    server.prescriptions = [prescriptionOf({ version: 2, lines: [amoxicillin, other] })]
    comeBack()
    await waitFor(() => expect(linesOf(region)).toHaveLength(2))
    expect(screen.queryByText(conflict)).toBeNull()
    server.prescriptions = [prescriptionOf({ version: 3, lines: [{ ...amoxicillin, dose: 2 }, other] })]
    comeBack()
    expect(await screen.findByText(conflict)).toBeInTheDocument()
    expect(within(form).getByRole('button', { name: 'Yadda saxla' })).toBeDisabled()
    expect(note).toHaveValue('səhər')
    expect(asked).toEqual([])

    await user.click(screen.getByRole('button', { name: 'Yenilə' }))
    await waitFor(() => expect(screen.queryByText(conflict)).toBeNull())
    expect(note).toHaveValue('səhər')
    await user.click(within(form).getByRole('button', { name: 'Yadda saxla' }))
    await waitFor(() => expect(within(region).queryByRole('form')).toBeNull())
    expect(asked).toMatchObject([{ path: '*/lines/*/directions', ifMatch: '"3"', body: { note: 'səhər' } }])
  })

  it('a new line being written when a colleague issues the draft is kept, and starts the next prescription', async () => {
    const { server, asked } = stubPrescriptionApi([prescriptionOf()])
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    await choose(user, await card('Resept'), words.az.search, 'göz', words.az.names[1])
    await user.type(screen.getByRole('textbox', { name: /^Doza/ }), '0,1')
    await user.selectOptions(screen.getByRole('combobox', { name: /Yeridilmə/ }), 'Gözə')
    await user.selectOptions(screen.getByRole('combobox', { name: /Tezlik/ }), 'Bir dəfə')

    server.prescriptions = [issuedOf()]
    comeBack()
    expect(await screen.findByText(conflict)).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /^Doza/ })).toHaveValue('0,1')
    await user.click(screen.getByRole('button', { name: 'Yenilə' }))
    await waitFor(() => expect(screen.queryByText(conflict)).toBeNull())
    await user.click(screen.getByRole('button', { name: words.az.add }))
    await waitFor(async () => expect(linesOf(await card('Resept 2'))).toHaveLength(1))
    expect(linesOf(await card('Resept 1'))).toHaveLength(1)
    expect(asked).toMatchObject([{ path: '*', body: { line: { dose: 0.1 } } }])
  })

  it('a line being changed when a colleague issues the draft says so, and Refresh closes its form', async () => {
    const { server } = stubPrescriptionApi([prescriptionOf()])
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    await user.click(within(await card('Resept')).getByRole('button', { name: `Redaktə et: ${words.az.names[0]}` }))
    server.prescriptions = [issuedOf()]
    comeBack()
    expect(await screen.findByText(conflict)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Yenilə' }))
    await waitFor(() => expect(screen.queryByRole('form')).toBeNull())
    expect(within(await card('Resept')).getByText(words.az.issuedLine)).toBeInTheDocument()
  })

  it('Remove pressed twice sends one change, and refuses nothing', async () => {
    const { asked } = stubPrescriptionApi([prescriptionOf()])
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    const region = await card('Resept')
    await user.dblClick(within(region).getByRole('button', { name: `Çıxar: ${words.az.names[0]}` }))
    await waitFor(() => expect(linesOf(region)).toHaveLength(0))
    expect(asked).toHaveLength(1)
    expect(screen.queryByText('Dəyişiklikləri yadda saxlamaq mümkün olmadı')).toBeNull()
  })

  it('a change a colleague beat says so, and Refresh shows the prescription as it now stands', async () => {
    const { server } = stubPrescriptionApi([prescriptionOf()])
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    await card('Resept')
    server.prescriptions = [issuedOf()]

    await user.click(screen.getByRole('button', { name: `Çıxar: ${words.az.names[0]}` }))
    expect(await screen.findByText('Siz redaktə edərkən başqa əməkdaş dəyişiklik edib')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Yenilə' }))
    expect(await screen.findByText(words.az.issuedLine)).toBeInTheDocument()
    expect(screen.queryByText('Siz redaktə edərkən başqa əməkdaş dəyişiklik edib')).toBeNull()
  })

  it('a refused Cancel prescription keeps the dialog open with the reason typed', async () => {
    const { server } = stubPrescriptionApi([issuedOf()])
    server.refuse = () => 'offline'
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    await user.click(within(await card('Resept')).getByRole('button', { name: words.az.cancel }))
    const dialog = await screen.findByRole('dialog')
    const reason = within(dialog).getByRole('textbox', { name: /Ləğv səbəbi/ })
    await user.type(reason, 'səhv doza')
    await user.click(within(dialog).getByRole('button', { name: words.az.cancel }))
    expect(await within(dialog).findByText('Dəyişiklikləri yadda saxlamaq mümkün olmadı')).toBeInTheDocument()
    expect(reason).toHaveValue('səhv doza')
  })

  it('Cancel visit with an issued prescription is refused, and the page says so and stays', async () => {
    const { server } = stubPrescriptionApi([issuedOf()])
    server.cancelVisit = () =>
      Response.json(
        { type: 'about:blank', title: 'Conflict', status: 409, code: 'vetora.visit_has_medicines' },
        { status: 409, headers: { 'content-type': 'application/problem+json' } },
      )
    const user = userEvent.setup()
    const { router } = renderApp(`/visits/${visitId}`)
    await card('Resept')
    await user.click(await screen.findByRole('button', { name: 'Qəbulu ləğv et' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Qəbulu ləğv et' }))
    expect(
      await screen.findByText(
        'Qəbulda rəsmiləşdirilmiş resept var. Əvvəlcə resepti ləğv edin və ya qəbulu tamamlayın.',
      ),
    ).toBeInTheDocument()
    expect(router.state.location.pathname).toBe(`/visits/${visitId}`)
  })
})
