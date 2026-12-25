import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ControlledDrugs, DrugRegister } from '@vetora/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { type Answer, axeOptions, meOf, problemAnswer, renderApp, stubApi, violationsOf } from '../test-support'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const me = meOf()
const drugsPath = `/api/p/${me.practice.id}/controlled-drugs`
const ketamine = '019a3f00-0000-7000-8000-0000000007a6'
const butorphanol = '019a3f00-0000-7000-8000-0000000007a7'

const drugs: ControlledDrugs = {
  drugs: [
    {
      id: ketamine,
      names: { az: 'Ketamin', ru: 'Кетамин', en: 'Ketamine' },
      strength: '50 mg/ml',
      unit: 'ampoule',
      balance: 7,
    },
    {
      id: butorphanol,
      names: { az: 'Butorfanol', ru: 'Буторфанол', en: 'Butorphanol' },
      strength: null,
      unit: 'ml',
      balance: 0,
    },
  ],
}
const empty: DrugRegister = { balanceBefore: 0, entries: [], balanceAfter: 0 }

const leyla = { id: me.id, displayName: 'Leyla Həsənova' }
const batch = { number: 'K-2207', expiryOn: '2028-03-31' }
const visitOf = (completed: boolean, name: string) => ({
  id: '019a3f00-0000-7000-8000-0000000000f1',
  completed,
  patient: { id: '019a3f00-0000-7000-8000-0000000000e1', name },
  client: {
    id: '019a3f00-0000-7000-8000-00000000c1e1',
    firstName: 'Aysel',
    lastName: 'Məmmədova',
    patronymic: null,
  },
})

/** A delivery of ten, two dispensed at a completed visit, and half of one given at a visit not completed, 00:30 in Baku. */
const register: DrugRegister = {
  balanceBefore: 0,
  entries: [
    {
      number: 1,
      kind: 'receipt',
      occurredAt: '2026-12-02T06:00:00.000Z',
      quantity: 10,
      balanceAfter: 10,
      batch,
      delivery: { supplier: 'Vetfarm', documentNumber: '118' },
      visit: null,
      dose: null,
      signedBy: leyla,
    },
    {
      number: 2,
      kind: 'dispense',
      occurredAt: '2026-12-03T06:15:00.000Z',
      quantity: -2,
      balanceAfter: 8,
      batch,
      delivery: null,
      visit: visitOf(true, 'Şəkər'),
      dose: null,
      signedBy: leyla,
    },
    {
      number: 3,
      kind: 'administration',
      occurredAt: '2026-12-03T20:30:00.000Z',
      quantity: -1,
      balanceAfter: 7,
      batch,
      delivery: null,
      visit: visitOf(false, 'Bəbir'),
      dose: 0.5,
      signedBy: leyla,
    },
  ],
  balanceAfter: 7,
}

const words = {
  az: {
    title: 'Nəzarət olunan dərmanlar',
    drug: 'Dərman',
    name: 'Ketamin 50 mg/ml',
    from: 'Başlanğıc tarixi',
    to: 'Bitmə tarixi',
    columns: ['№', 'Tarix', 'Əməliyyat', 'Pasiyent', 'Tətbiq edilən doza', 'Miqdar', 'Qalıq', 'İmza edən'],
    before: 'Dövrün əvvəlinə qalıq: 0 ampul',
    after: 'Dövrün sonuna qalıq: 7 ampul',
    given: ['Qəbulda tətbiq edilib', '04.12.2026', '00:30', 'Qəbul tamamlanmayıb', '0,5', '−1', '7'],
    received: ['Mədaxil', 'Vetfarm · № 118', '+10'],
    print: 'Çap et',
    sheet: 'Nəzarət olunan dərmanların qeydiyyat jurnalı',
    responsible: 'Məsul şəxs',
    close: 'Bağla',
  },
  ru: {
    title: 'Препараты на учёте',
    drug: 'Препарат',
    name: 'Кетамин 50 mg/ml',
    from: 'Дата с',
    to: 'Дата по',
    columns: ['№', 'Дата', 'Операция', 'Пациент', 'Введённая доза', 'Количество', 'Остаток', 'Сотрудник'],
    before: 'Остаток на начало периода: 0 ампул',
    after: 'Остаток на конец периода: 7 ампул',
    given: ['Применено на приёме', '04.12.2026', '00:30', 'Приём не завершён', '0,5', '−1', '7'],
    received: ['Приход', 'Vetfarm · № 118', '+10'],
    print: 'Печать',
    sheet: 'Журнал учёта контролируемых препаратов',
    responsible: 'Ответственное лицо',
    close: 'Закрыть',
  },
  en: {
    title: 'Controlled drugs',
    drug: 'Medication',
    name: 'Ketamine 50 mg/ml',
    from: 'From',
    to: 'To',
    columns: ['No.', 'Date', 'Movement', 'Patient', 'Dose given', 'Quantity', 'On hand', 'Signed by'],
    before: 'On hand before: 0 ampoules',
    after: 'On hand after: 7 ampoules',
    given: ['Given in the room', '4 Dec 2026', '00:30', 'Visit not completed', '0.5', '−1', '7'],
    received: ['Stock received', 'Vetfarm · No. 118', '+10'],
    print: 'Print',
    sheet: 'Controlled drug register',
    responsible: 'Responsible person',
    close: 'Close',
  },
} as const
type Language = keyof typeof words

/**
 * The controlled drug register's page and its printed sheet (#56; spec #54, "Web app"), seam 3: the drug and the period
 * asked for, an entry as an inspector reads it, the visit that is not completed yet, and one table on screen and paper.
 */
describe('the controlled drugs page (#56, seam 3)', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T06:00:00.000Z') }))
  afterEach(() => vi.useRealTimers())

  /** What the page asked of a drug's register: the drug and the period. */
  const asked = () =>
    fetchMock.mock.calls
      .map(([input]) => new URL(input instanceof Request ? input.url : String(input), 'http://x'))
      .filter(({ pathname }) => pathname.endsWith('/entries'))
      .map(({ pathname, search }) => pathname.replace(`${drugsPath}/`, '').replace('/entries', '') + search)

  function opened(language: Language, answers: { drugs?: () => Answer; register?: () => Answer } = {}) {
    setLanguage(language)
    fetchMock.mockClear()
    stubApi(fetchMock, {
      'GET /api/me': () => Response.json(meOf({ language })),
      [`GET ${drugsPath}`]: answers.drugs ?? (() => Response.json(drugs)),
      [`GET ${drugsPath}/${ketamine}/entries`]: answers.register ?? (() => Response.json(register)),
      [`GET ${drugsPath}/${butorphanol}/entries`]: () => Response.json(empty),
    })
    renderApp('/controlled-drugs')
    return { w: words[language], user: userEvent.setup() }
  }
  const choose = async (user: ReturnType<typeof userEvent.setup>, w: (typeof words)[Language], id = ketamine) =>
    user.selectOptions(await screen.findByLabelText(w.drug), id)
  const textOf = (element: HTMLElement) => element.textContent?.replaceAll('\u00a0', ' ')

  it.each(['az', 'ru', 'en'] as const)(
    '%s: RX-4, RX-2: shows what moved, for whom, the dose beside what was taken, the balances and who signed, and prints the same',
    async (language) => {
      const { w, user } = opened(language)
      expect(await screen.findByRole('heading', { level: 1, name: w.title })).toBeInTheDocument()
      await choose(user, w)
      const page = await screen.findByRole('region', { name: w.name })
      const table = await within(page).findByRole('table', { name: w.name })
      expect(within(table).getAllByRole('columnheader').map(textOf)).toEqual(w.columns)
      const [, received, dispensed, given] = within(table).getAllByRole('row')
      for (const word of w.received) expect(textOf(received as HTMLElement)).toContain(word)
      for (const word of w.given) expect(textOf(given as HTMLElement)).toContain(word)
      expect(textOf(given as HTMLElement)).toContain('Məmmədova Aysel')
      expect(textOf(dispensed as HTMLElement)).not.toContain(w.given[3])
      expect(textOf(page)).toContain(w.before)
      expect(textOf(page)).toContain(w.after)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await user.click(screen.getByRole('button', { name: w.print }))
      const sheet = within(await screen.findByRole('dialog')).getByRole('article')
      expect(within(sheet).getByRole('heading', { level: 1, name: w.sheet })).toBeInTheDocument()
      for (const word of ['Alfa Vet', 'Nərimanov', w.name, w.before, ...w.given, w.after, w.responsible])
        expect(textOf(sheet)).toContain(word)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      await user.click(screen.getByRole('button', { name: w.close }))
      expect(screen.queryByRole('dialog')).toBeNull()
    },
  )

  it('opens on the first drug by name and the month so far, and asks again for another drug or day', async () => {
    const { w, user } = opened('en')
    expect(await screen.findByText('No entries in this period')).toBeInTheDocument()
    expect(asked()).toEqual([`${butorphanol}?from=2026-12-01&to=2026-12-25`])
    await choose(user, w)
    await screen.findByRole('table', { name: w.name })
    const from = screen.getByLabelText(w.from)
    await user.clear(from)
    await user.type(from, '15.11.2026')
    await user.tab()
    await waitFor(() => expect(asked().at(-1)).toBe(`${ketamine}?from=2026-11-15&to=2026-12-25`))
  })

  it.each([
    ['31.02.2026', 'Enter a date as'],
    ['', 'Fill in this field'],
    ['01.01.2027', 'Choose a day no earlier than the first'],
    ['01.12.2025', 'Choose a period of up to a year'],
  ])('a period from %s is not asked for, says why, and cannot be printed', async (day, message) => {
    const { w, user } = opened('en')
    await screen.findByText('No entries in this period')
    const from = screen.getByLabelText(w.from)
    await user.clear(from)
    if (day) await user.type(from, day)
    await user.tab()
    expect(await screen.findByText(message, { exact: false })).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByRole('button', { name: w.print })).toBeDisabled()
    expect(asked()).toHaveLength(1)
  })

  it('a practice with no controlled drug says so; a register that could not be read says that, and Try again asks again', async () => {
    opened('en', { drugs: () => Response.json({ drugs: [] }) })
    expect(await screen.findByText('No controlled drugs')).toBeInTheDocument()
    cleanup()

    let calls = 0
    const { w, user } = opened('en', {
      drugs: () => Response.json({ drugs: [drugs.drugs[0]] }),
      register: () => (++calls === 1 ? problemAnswer(500, 'Internal server error') : Response.json(register)),
    })
    expect(await screen.findByText('This page could not be loaded')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('table', { name: w.name })).toBeInTheDocument()
  })
})
