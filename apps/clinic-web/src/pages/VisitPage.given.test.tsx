import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import type { Administration, DoseBasis, Me, UsableLots } from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { i18next, setLanguage } from '../i18n'
import { axeOptions, meOf, problemAnswer, renderApp, violationsOf } from '../test-support'
import {
  card,
  choose,
  emptyInvoice,
  me,
  NBSP,
  products,
  stubPrescriptionApi as stub,
  visitId,
} from './prescription-test-support'

/**
 * Given in the room on the visit page (#46; spec #41, "Web app"; stories 54 to 62), seam 3: a drug given with its dose,
 * route and batch and part of an ampoule taking a whole one, its dose worked out by the calculator (#47), a consumable used without a dose, the table, the message
 * for each refusal, and what each role sees, in each language. The API is the fake of prescription-test-support.tsx.
 */

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const as = (role: Me['practice']['roles'][number], language: Language = 'en') =>
  meOf({ language, practice: { ...me.practice, roles: [role] } })

const lots: UsableLots['lots'] = [
  { id: '019a3f00-0000-7000-8000-000000000b01', number: 'L-1', expiryOn: '2027-05-31', onHand: 3, stockLocation: null },
  { id: '019a3f00-0000-7000-8000-000000000b02', number: 'L-2', expiryOn: '2028-01-15', onHand: 9, stockLocation: null },
]
const [first, second] = lots as [(typeof lots)[number], (typeof lots)[number]]
const productId = (name: string) => products.find((item) => item.names.en === name)?.id
const issuedInvoice = () => ({
  ...emptyInvoice,
  status: 'issued' as const,
  number: '41',
  issuedAt: '2026-10-27T05:40:00.000Z',
})

/** 10 mg in an ampoule, 1 mg per kg for a cat and up to 2; weighed today at 4.2 kg. */
const maropitantBasis: DoseBasis = {
  weight: { kg: 4.2, occurredAt: new Date().toISOString(), onThisVisit: true },
  concentration: { amount: 10, unit: 'mg' },
  doses: [{ route: null, usualPerKg: 1, maxPerKg: 2, unit: 'mg' }],
}

/** Two pieces of gauze used, as the API lists them. */
const given = (overrides: Partial<Administration> = {}): Administration => ({
  id: '019a3f00-0000-7000-8000-000000000c01',
  productId: productId('Gauze') as string,
  names: { az: 'Tənzif', ru: 'Марля', en: 'Gauze' },
  strength: null,
  unit: 'piece',
  given: null,
  quantity: 2,
  batch: { number: 'L-1', expiryOn: '2027-05-31' },
  schedule: null,
  givenBy: { id: me.id, displayName: 'Leyla Həsənova' },
  givenAt: '2026-10-27T05:20:00.000Z',
  ...overrides,
})

const words = {
  en: {
    card: 'Given in the room',
    invoice: 'Invoice',
    search: 'Add a medication or consumable',
    drug: 'Maropitant 10 mg/ml',
    gauze: 'Gauze',
    food: 'Dry food',
    typed: 'maro',
    dose: 'Dose',
    perKg: 'Dose per kg',
    working: `4.2${NBSP}kg × 1${NBSP}mg/kg ÷ 10${NBSP}mg/ampoule = 0.42`,
    aboveMax: 'Above the maximum dose',
    calculated: `Calculated: 4.2${NBSP}kg × 3${NBSP}mg/kg ÷ 10${NBSP}mg/ampoule = 1.26`,
    route: 'Route',
    subcutaneous: 'Subcutaneous',
    batch: 'Batch',
    quantity: 'Quantity from stock',
    record: 'Record',
    cancel: 'Cancel',
    close: 'Close',
    toast: 'Recorded',
    headers: ['Product', 'Dose', 'Route', 'Quantity from stock', 'Batch', 'Given by'],
    half: '0.5',
    drugRow: [`0.5${NBSP}ampoules`, 'Subcutaneous', `1${NBSP}ampoule`, 'L-1', 'Leyla Həsənova09:20'],
    gauzeRow: ['', '', `2${NBSP}pcs`, 'L-1', 'Leyla Həsənova09:20'],
    charged: `1${NBSP}ampoule`,
    empty: 'Nothing given yet',
    noDose: 'Enter the dose, such as 0.5',
    noRoute: 'Choose the route',
    noQuantity: 'Enter the quantity, such as 14',
    beyondBatch: (amount: number) => `Enter no more than the batch holds: ${amount}${NBSP}ampoules`,
    batchGone: 'Choose another batch: this one can no longer be used',
    refused: 'It could not be recorded',
    invoiced: "The visit's invoice is already issued, and nothing can be added to it.",
    none: 'No usable batch',
    cancelVisit: 'Cancel visit',
    visitGiven: 'Something was given to the patient at it. Complete the visit instead.',
  },
  az: {
    card: 'Qəbulda tətbiq edilib',
    invoice: 'Hesab-faktura',
    search: 'Dərman və ya sərfiyyat materialı əlavə et',
    drug: 'Maropitant 10 mg/ml',
    gauze: 'Tənzif',
    food: 'Quru yem',
    typed: 'maro',
    dose: 'Doza',
    perKg: '1 kq üçün doza',
    working: `4,2${NBSP}kq × 1${NBSP}mq/kq ÷ 10${NBSP}mq/ampula = 0,42`,
    aboveMax: 'Maksimum dozadan yüksəkdir',
    calculated: `Hesablanıb: 4,2${NBSP}kq × 3${NBSP}mq/kq ÷ 10${NBSP}mq/ampula = 1,26`,
    route: 'Yeridilmə yolu',
    subcutaneous: 'Dərialtı',
    batch: 'Seriya',
    quantity: 'Anbardan götürülən miqdar',
    record: 'Qeydə al',
    cancel: 'İmtina',
    close: 'Bağla',
    toast: 'Qeydə alındı',
    headers: ['Məhsul', 'Doza', 'Yeridilmə yolu', 'Anbardan götürülən miqdar', 'Seriya', 'Tətbiq edən'],
    half: '0,5',
    drugRow: [`0,5${NBSP}ampula`, 'Dərialtı', `1${NBSP}ampula`, 'L-1', 'Leyla Həsənova09:20'],
    gauzeRow: ['', '', `2${NBSP}əd.`, 'L-1', 'Leyla Həsənova09:20'],
    charged: `1${NBSP}ampula`,
    empty: 'Hələ heç nə tətbiq edilməyib',
    noDose: 'Dozanı daxil edin, məsələn 0,5',
    noRoute: 'Yeridilmə yolunu seçin',
    noQuantity: 'Miqdarı daxil edin, məsələn 14',
    beyondBatch: (amount: number) => `Seriyanın qalığından çox daxil etməyin: ${amount}${NBSP}ampula`,
    batchGone: 'Başqa seriya seçin: bu seriyadan artıq istifadə etmək olmaz',
    refused: 'Qeydə almaq mümkün olmadı',
    invoiced: 'Qəbulun hesab-fakturası artıq rəsmiləşdirilib, ona heç nə əlavə etmək olmur.',
    none: 'Yararlı seriya yoxdur',
    cancelVisit: 'Qəbulu ləğv et',
    visitGiven: 'Qəbulda pasiyentə dərman və ya material tətbiq edilib. Əvəzində qəbulu tamamlayın.',
  },
  ru: {
    card: 'Применено на приёме',
    invoice: 'Счёт',
    search: 'Добавить препарат или расходный материал',
    drug: 'Маропитант 10 mg/ml',
    gauze: 'Марля',
    food: 'Сухой корм',
    typed: 'маро',
    dose: 'Доза',
    perKg: 'Доза на кг',
    working: `4,2${NBSP}кг × 1${NBSP}мг/кг ÷ 10${NBSP}мг/`,
    aboveMax: 'Выше максимальной дозы',
    calculated: `Рассчитано: 4,2${NBSP}кг × 3${NBSP}мг/кг ÷ 10${NBSP}мг/`,
    route: 'Путь введения',
    subcutaneous: 'Подкожно',
    batch: 'Серия',
    quantity: 'Количество со склада',
    record: 'Записать',
    cancel: 'Отмена',
    close: 'Закрыть',
    toast: 'Записано',
    headers: ['Товар', 'Доза', 'Путь введения', 'Количество со склада', 'Серия', 'Сотрудник'],
    half: '0,5',
    drugRow: [`0,5${NBSP}ампулы`, 'Подкожно', `1${NBSP}ампула`, 'L-1', 'Leyla Həsənova09:20'],
    gauzeRow: ['', '', `2${NBSP}шт.`, 'L-1', 'Leyla Həsənova09:20'],
    charged: `1${NBSP}ампула`,
    empty: 'Пока ничего не применялось',
    noDose: 'Введите дозу, например 0,5',
    noRoute: 'Выберите путь введения',
    noQuantity: 'Введите количество, например 14',
    beyondBatch: (amount: number) =>
      `Введите не больше остатка серии: ${amount}${NBSP}${amount < 5 ? 'ампулы' : 'ампул'}`,
    batchGone: 'Выберите другую серию: эту использовать больше нельзя',
    refused: 'Не удалось записать',
    invoiced: 'По приёму уже выставлен счёт, добавить в него ничего нельзя.',
    none: 'Нет доступной серии',
    cancelVisit: 'Отменить приём',
    visitGiven: 'На приёме пациенту применяли препараты или материалы. Завершите приём.',
  },
} as const satisfies Record<Language, unknown>

type Words = (typeof words)[Language]

/** The text of an element with its NBSPs, which Testing Library's own matchers turn into spaces. */
const shows = (element: HTMLElement, text: string) => waitFor(() => expect(element.textContent, text).toContain(text))

describe('given in the room on the visit page (#46, seam 3)', () => {
  beforeEach(async () => {
    fetchMock.mockReset()
    dismissToast()
    await act(() => setLanguage('en'))
  })

  async function opened({
    language = 'en' as Language,
    who = as('assistant', language),
    offered = lots,
    invoice = null as ReturnType<typeof issuedInvoice> | null,
  } = {}) {
    const { server, asked } = stub(fetchMock, [], who)
    server.lots = offered
    server.invoice = invoice
    renderApp(`/visits/${visitId}`)
    const w = words[language]
    return { server, asked, w, region: await card(w.card), user: userEvent.setup() }
  }

  const drugForm = async (user: UserEvent, region: HTMLElement, w: Words) => {
    const form = await choose(user, region, w.search, w.typed, w.drug)
    await waitFor(() => expect(field(form, w.dose)).toHaveFocus())
    return form
  }
  const field = (form: HTMLElement, name: string) =>
    within(form).getByRole('textbox', { name: new RegExp(`^${name}( \\*)?$`) }) as HTMLInputElement
  const pick = (form: HTMLElement, name: string) =>
    within(form).getByRole('combobox', { name: new RegExp(`^${name}`) }) as HTMLSelectElement
  const type = async (user: UserEvent, input: HTMLElement, text: string) => {
    await user.clear(input)
    await user.type(input, text)
  }
  const press = (user: UserEvent, region: HTMLElement, name: string) =>
    user.click(within(region).getByRole('button', { name }))
  const search = (region: HTMLElement, w: Words) => within(region).findByRole('combobox', { name: w.search })
  /** The rows of the table, as text, without the names. */
  const rows = (region: HTMLElement) =>
    [...region.querySelectorAll('tbody tr:not(.vt-table-empty)')].map((row) =>
      [...row.querySelectorAll('td, th')].slice(1).map((cell) => cell.textContent),
    )

  for (const language of languages) {
    it(`${language}: half an ampoule is given and takes a whole one; gauze is used without a dose; both are in the table and on the invoice`, async () => {
      const { w, region, user, asked } = await opened({ language })
      const invoice = await card(w.invoice)
      expect(within(region).getByText(w.empty)).toBeTruthy()
      expect(
        within(region)
          .getAllByRole('columnheader')
          .map((header) => header.textContent),
      ).toEqual(w.headers)

      let form = await drugForm(user, region, w)
      expect(pick(form, w.batch).value).toBe(first.id)
      await type(user, field(form, w.dose), w.half)
      expect(field(form, w.quantity).value).toBe('1')
      await user.selectOptions(pick(form, w.route), w.subcutaneous)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      await press(user, region, w.record)
      // The search is back, with the focus, for the next one.
      await waitFor(async () => expect(await search(region, w)).toHaveFocus())
      expect(await screen.findByText(w.toast)).toBeTruthy()
      expect(rows(region)).toEqual([w.drugRow])
      await shows(within(invoice).getByRole('table'), w.charged)

      form = await choose(user, region, w.search, w.gauze, w.gauze)
      expect(within(form).queryByRole('textbox', { name: new RegExp(`^${w.dose}`) })).toBeNull()
      expect(within(form).queryByRole('combobox', { name: new RegExp(`^${w.route}`) })).toBeNull()
      await waitFor(() => expect(field(form, w.quantity)).toHaveFocus())
      await user.keyboard('2{Enter}')
      await search(region, w)
      expect(rows(region)).toEqual([w.drugRow, w.gauzeRow])
      expect(asked).toEqual([
        {
          path: '*',
          ifMatch: null,
          body: {
            productId: productId('Maropitant'),
            lotId: first.id,
            given: { dose: 0.5, route: 'subcutaneous' },
            quantity: 1,
          },
        },
        {
          path: '*',
          ifMatch: null,
          body: { productId: productId('Gauze'), lotId: first.id, given: null, quantity: 2 },
        },
      ])
      // Recorded, nothing can be changed or taken back: only a date for the next one can follow (#92).
      const buttons = within(within(region).getByRole('table')).getAllByRole('button')
      expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
        expect.stringContaining(i18next.t('preventive.schedule')),
      ])
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    }, 20_000)

    it(`${language}: the dose is worked out from the weight and, whole, takes the quantity with it; the table shows what it came from`, async () => {
      const { w, region, user, server, asked } = await opened({ language })
      server.basis = maropitantBasis
      const form = await drugForm(user, region, w)
      const shown = (value: string) => (language === 'en' ? value : value.replace('.', ','))
      await waitFor(() => expect(field(form, w.dose).value).toBe(shown('0.42')))
      expect(field(form, w.perKg).value).toBe('1')
      expect(field(form, w.quantity).value).toBe('1')
      await shows(form, w.working)

      await type(user, field(form, w.perKg), '3')
      expect(field(form, w.dose).value).toBe(shown('1.26'))
      expect(field(form, w.quantity).value).toBe('2')
      await shows(form, w.aboveMax)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      // Rounded to what the syringe shows: what is recorded keeps both.
      await type(user, field(form, w.dose), shown('1.2'))
      await user.selectOptions(pick(form, w.route), w.subcutaneous)
      expect(field(form, w.dose).value).toBe(shown('1.2'))
      await press(user, region, w.record)
      await waitFor(() => expect(rows(region)).toHaveLength(1))
      expect(rows(region)[0]?.[0]).toContain(w.calculated)
      expect(asked[0]?.body).toMatchObject({
        given: { dose: 1.2, calculation: { perKg: 3, unit: 'mg', shown: 1.26 } },
        quantity: 2,
      })
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    }, 20_000)

    it(`${language}: what is missing or beyond the batch is said under its field, and each refusal by what stands now`, async () => {
      const { w, region, user, server, asked } = await opened({ language })
      const form = await drugForm(user, region, w)
      await press(user, region, w.record)
      await shows(form, w.noDose)
      await shows(form, w.noRoute)
      await shows(form, w.noQuantity)

      await type(user, field(form, w.dose), '4')
      await shows(form, w.beyondBatch(3))
      // The other batch holds enough.
      await user.selectOptions(pick(form, w.batch), second.id)
      await waitFor(() => expect(field(form, w.quantity).getAttribute('aria-invalid')).not.toBe('true'))
      await user.selectOptions(pick(form, w.route), w.subcutaneous)
      expect(asked).toEqual([])

      const refuse = (rule: string, meanwhile: () => void) => {
        server.refuse = () => {
          server.refuse = undefined
          meanwhile()
          return problemAnswer(409, 'Refused by a rule of the record', rule)
        }
      }
      refuse('vetora.stock_below_zero', () => {
        server.lots = [first, { ...second, onHand: 2 }]
      })
      await press(user, region, w.record)
      await shows(form, w.beyondBatch(2))
      await waitFor(() => expect(field(form, w.quantity)).toHaveFocus())

      await type(user, field(form, w.quantity), '2')
      refuse('vetora.lot_not_usable', () => {
        server.lots = [first]
      })
      await press(user, region, w.record)
      await shows(form, w.batchGone)
      await waitFor(() => expect(pick(form, w.batch)).toHaveFocus())
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      await user.selectOptions(pick(form, w.batch), first.id)

      refuse('vetora.frozen_record', () => {
        server.invoice = issuedInvoice()
      })
      await press(user, region, w.record)
      await shows(region, w.refused)
      await shows(region, w.invoiced)
      expect(within(region).queryByRole('button', { name: w.record })).toBeNull()
      await press(user, region, w.close)
      // No search any more, and why.
      await waitFor(() => expect(within(region).queryByRole('combobox')).toBeNull())
      await shows(region, w.invoiced)
    }, 20_000)

    it(`${language}: Cancel visit once something was given is refused, and says what to do`, async () => {
      const { w, user, server } = await opened({ language, who: as('veterinarian', language) })
      server.cancelVisit = () =>
        problemAnswer(409, 'Refused by a rule of the record', 'vetora.visit_has_administrations')
      await user.click(await screen.findByRole('button', { name: w.cancelVisit }))
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: w.cancelVisit }))
      expect(await screen.findByText(w.visitGiven)).toBeTruthy()
    })
  }

  it.each(languages)('%s: with no usable batch the form says so', async (language) => {
    const { w, region, user } = await opened({ language, offered: [] })
    await user.type(await search(region, w), w.typed)
    await user.click(await screen.findByRole('option', { name: new RegExp(w.drug) }))
    await shows(region, w.none)
    expect(within(region).queryByRole('button', { name: w.record })).toBeNull()
    await press(user, region, w.close)
    await waitFor(async () => expect(await search(region, w)).toHaveFocus())
  })

  it('what is only sold is not found', async () => {
    const { w, region, user } = await opened()
    await user.type(await search(region, w), w.food)
    expect(await screen.findByText('No results')).toBeTruthy()
    expect(screen.queryByRole('option')).toBeNull()
  })

  it.each([
    ['az', 'Ketamin 50 mg/ml', 'Nəzarət olunan dərman: jurnalda sizin adınızla qeyd olunur.'],
    ['ru', 'Кетамин 50 mg/ml', 'Контролируемый препарат: запись в журнале будет на ваше имя.'],
    ['en', 'Ketamine 50 mg/ml', 'Controlled drug: it is entered in the register under your name.'],
  ] as const)(
    '%s: a controlled drug says that it is entered in the register; another does not (RX-4, #55)',
    async (language, name, note) => {
      const { w, region, user } = await opened({ language })
      await drugForm(user, region, w)
      expect(region.textContent).not.toContain(note)
      await press(user, region, w.cancel)
      await choose(user, region, w.search, name.slice(0, 4), name)
      await shows(region, note)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )

  it('the quantity follows the dose until it is typed, and a millilitre is taken exactly', async () => {
    const { w, region, user } = await opened()
    let form = await drugForm(user, region, w)
    await type(user, field(form, w.dose), '1.5')
    expect(field(form, w.quantity).value).toBe('2')
    await user.clear(field(form, w.dose))
    expect(field(form, w.quantity).value).toBe('')
    await type(user, field(form, w.dose), '0.2')
    expect(field(form, w.quantity).value).toBe('1')
    await type(user, field(form, w.quantity), '3')
    await type(user, field(form, w.dose), '2')
    expect(field(form, w.quantity).value).toBe('3')
    await press(user, region, w.cancel)

    form = await choose(user, region, w.search, 'eye', 'Eye drops')
    await type(user, field(form, w.dose), '0.25')
    expect(field(form, w.quantity).value).toBe('0.25')
  })

  it('a dose shown from a weight since changed is asked to refresh, and is worked out again; a consumable asks for none', async () => {
    const { w, region, user, server, asked } = await opened()
    server.basis = maropitantBasis
    const form = await drugForm(user, region, w)
    await waitFor(() => expect(field(form, w.dose).value).toBe('0.42'))
    await user.selectOptions(pick(form, w.route), w.subcutaneous)
    server.basis = { ...maropitantBasis, weight: { kg: 3.9, occurredAt: new Date().toISOString(), onThisVisit: true } }
    await press(user, region, w.record)
    await user.click(await within(region).findByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(field(form, w.dose).value).toBe('0.39'))
    await press(user, region, w.record)
    await waitFor(() => expect(rows(region)).toHaveLength(1))
    // As offered, the weight and the dose per kg say it all.
    expect(rows(region)[0]?.[0]).toMatch(/× 1\smg\/kg$/)
    expect(asked.at(-1)?.body).toMatchObject({ given: { dose: 0.39, calculation: { shown: 0.39 } }, quantity: 1 })

    const gauze = await choose(user, region, w.search, w.gauze, w.gauze)
    expect(within(gauze).queryByRole('textbox', { name: w.perKg })).toBeNull()
    await type(user, field(gauze, w.quantity), '1')
    await press(user, region, w.record)
    await waitFor(() => expect(rows(region)).toHaveLength(2))
    expect(asked.at(-1)?.body).toMatchObject({ given: null })
  })

  it('a lost answer is sent again as the same act; one changed after it went through asks to refresh, and is then another', async () => {
    const { w, region, user, server, asked } = await opened()
    const form = await choose(user, region, w.search, w.gauze, w.gauze)
    await type(user, field(form, w.quantity), '1')
    server.loseAnswers = true
    server.loseInvoice = true
    await press(user, region, w.record)
    await shows(region, 'The changes could not be saved')
    server.loseAnswers = false
    server.loseInvoice = false
    // The table already shows what went through.
    await waitFor(() => expect(rows(region)).toHaveLength(1))

    await type(user, field(form, w.quantity), '2')
    await press(user, region, w.record)
    await shows(region, 'Someone else changed this while you were editing')
    await user.click(within(region).getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(within(region).queryByRole('button', { name: 'Refresh' })).toBeNull())
    expect(region).toContainElement(document.activeElement as HTMLElement)
    await press(user, region, w.record)
    await waitFor(() => expect(rows(region)).toHaveLength(2))
    expect(asked.map((item) => (item.body as { quantity: number }).quantity)).toEqual([1, 2, 2])
  })

  it('one whose answer was lost, and that emptied its batch, is not asked for again: the invoice shows it was done', async () => {
    const { w, region, user, server, asked } = await opened()
    const form = await drugForm(user, region, w)
    await type(user, field(form, w.dose), '3')
    await user.selectOptions(pick(form, w.route), w.subcutaneous)
    server.loseAnswers = true
    await press(user, region, w.record)
    await waitFor(async () => expect(await search(region, w)).toHaveFocus())
    expect(await screen.findByText(w.toast)).toBeTruthy()
    expect(rows(region)).toHaveLength(1)
    expect(asked).toHaveLength(1)
  })

  it('an answer that comes after its form was cancelled leaves the next form alone', async () => {
    const { w, region, user, server } = await opened()
    let form = await choose(user, region, w.search, w.gauze, w.gauze)
    await type(user, field(form, w.quantity), '1')
    let release = () => {}
    server.hold = new Promise((resolve) => {
      release = resolve
    })
    await press(user, region, w.record)
    await press(user, region, w.cancel)
    form = await drugForm(user, region, w)
    await type(user, field(form, w.dose), '2')
    release()
    expect(await screen.findByText(w.toast)).toBeTruthy()
    await waitFor(() => expect(rows(region)).toHaveLength(1))
    expect(field(form, w.dose).value).toBe('2')
    expect(form).toBeInTheDocument()
  })

  it('a visit cancelled elsewhere asks to refresh, and the page then no longer shows it', async () => {
    const { w, region, user, server } = await opened()
    const form = await choose(user, region, w.search, w.gauze, w.gauze)
    await type(user, field(form, w.quantity), '1')
    server.visitGone = true
    await press(user, region, w.record)
    await shows(region, 'Someone else changed this while you were editing')
    await user.click(within(region).getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText('This page could not be loaded')).toBeTruthy()
    expect(screen.queryByRole('region', { name: w.card })).toBeNull()
  })

  it('a time on another day has its date', async () => {
    const { server } = stub(fetchMock, [], as('assistant'))
    server.administrations = [given({ givenAt: '2026-10-28T06:00:00.000Z' })]
    renderApp(`/visits/${visitId}`)
    expect(rows(await card('Given in the room'))[0]?.at(-1)).toBe(`Leyla Həsənova28${NBSP}Oct${NBSP}2026 · 10:00`)
  })

  it.each(languages)('%s: a receptionist reads the table, with no search', async (language) => {
    const { server } = stub(fetchMock, [], as('receptionist', language))
    server.administrations = [given()]
    renderApp(`/visits/${visitId}`)
    const w = words[language]
    const region = await card(w.card)
    expect(rows(region)).toEqual([w.gauzeRow])
    expect(within(region).queryByRole('combobox')).toBeNull()
    expect(within(region).queryByRole('button')).toBeNull()
    expect(region.textContent).not.toContain(w.invoiced)
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  })

  it('a manager alone reads the table too', async () => {
    const { region, w } = await opened({ who: as('manager') })
    expect(within(region).getByText(w.empty)).toBeTruthy()
    expect(within(region).queryByRole('combobox')).toBeNull()
  })

  it.each(languages)('%s: an issued invoice is said in place of the search', async (language) => {
    const { region, w } = await opened({ language, invoice: issuedInvoice() })
    await shows(region, w.invoiced)
    expect(within(region).queryByRole('combobox')).toBeNull()
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  })
})
