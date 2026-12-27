import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import type { Me, Prescription, Services, UsableLots } from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { axeOptions, meOf, problemAnswer, renderApp, violationsOf } from '../test-support'
import {
  amoxicillin,
  card,
  emptyInvoice,
  issuedOf,
  me,
  NBSP,
  prescriptionOf,
  stubPrescriptionApi as stub,
  visitId,
} from './prescription-test-support'

/**
 * Dispensing on the visit page (#45; spec #41, "Web app"; stories 41 to 53), seam 3: the Dispense dialog and its
 * defaults, a medicine handed over in parts, the message for each refusal, the invoice's fixed line beside a service
 * that can still change, and the warning while medications wait, in each language. The API is the fake of
 * prescription-test-support.tsx.
 */

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

/** The desk: a receptionist, who dispenses and invoices and does not prescribe. */
const desk = (language: Language = 'en', role: Me['practice']['roles'][number] = 'receptionist') =>
  meOf({ language, practice: { ...me.practice, roles: [role] } })

const lots: UsableLots['lots'] = [
  {
    id: '019a3f00-0000-7000-8000-000000000b01',
    number: 'L-100',
    expiryOn: '2027-05-31',
    onHand: 86,
    stockLocation: null,
  },
  {
    id: '019a3f00-0000-7000-8000-000000000b02',
    number: 'L-200',
    expiryOn: '2028-01-15',
    onHand: 5,
    stockLocation: null,
  },
]
const [first, second] = lots as [(typeof lots)[number], (typeof lots)[number]]

const consultation: Services['services'][number] = {
  id: '019a3f00-0000-7000-8000-0000000005e1',
  names: { az: 'Müayinə', ru: 'Осмотр', en: 'Consultation' },
  category: 'consultation',
  priceMinor: 2500,
  currency: 'AZN',
}
/** The visit's draft with a consultation on it. */
const withService = () => ({
  ...emptyInvoice,
  lines: [
    {
      id: '019a3f00-0000-7000-8000-0000000001b1',
      kind: 'service' as const,
      serviceId: consultation.id,
      description: consultation.names,
      quantity: 1,
      unit: null,
      batches: [],
      available: null,
      productId: null,
      actId: null,
      unitPriceMinor: 2500,
      grossMinor: 2500,
      discount: null,
      totalMinor: 2500,
    },
  ],
  subtotalMinor: 2500,
  discount: null,
  totalMinor: 2500,
  remainderMinor: 2500,
})

const words = {
  en: {
    card: 'Prescription',
    invoice: 'Invoice',
    name: 'Amoxicillin 250 mg',
    dispense: 'Dispense',
    title: 'Dispensing',
    batch: 'Batch',
    quantity: 'Quantity',
    options: [`L-100 · 31${NBSP}May${NBSP}2027`, `L-200 · 15${NBSP}Jan${NBSP}2028`],
    batchHint: `Expiry date: 31${NBSP}May${NBSP}2027 · On hand: 86${NBSP}tablets`,
    left: `Left to dispense: 14${NBSP}tablets`,
    progress: (done: number) => `${done} of 14 dispensed`,
    toast: 'Medication dispensed',
    warning: `Not yet dispensed: 1${NBSP}medication`,
    line: ['Amoxicillin 250 mg', `Batch: L-100 · Expiry date: 31${NBSP}May${NBSP}2027`, `4${NBSP}tablets`],
    column: 'Service or product',
    remove: 'Remove: Consultation',
    editable: 'Quantity: Consultation',
    refused: 'The medication could not be dispensed',
    invoiced: "The visit's invoice is already issued, and nothing can be added to it.",
    cancelled: 'The prescription has been cancelled.',
    all: 'All of it has already been dispensed.',
    batchGone: 'Choose another batch: this one can no longer be used',
    tooMany: `Enter no more than is left to dispense: 14${NBSP}tablets`,
    tooManyNow: `Enter no more than is left to dispense: 2${NBSP}tablets`,
    beyondBatch: `Enter no more than the batch holds: 5${NBSP}tablets`,
    noNumber: 'Enter the quantity, such as 14',
    none: 'No usable batch',
    notSaved: 'The changes could not be saved',
  },
  az: {
    card: 'Resept',
    invoice: 'Hesab-faktura',
    name: 'Amoksisillin 250 mg',
    dispense: 'Burax',
    title: 'Buraxılış',
    batch: 'Seriya',
    quantity: 'Miqdar',
    options: ['L-100 · 31.05.2027', 'L-200 · 15.01.2028'],
    batchHint: `Son istifadə tarixi: 31.05.2027 · Qalıq: 86${NBSP}tablet`,
    left: `Hələ buraxılmayıb: 14${NBSP}tablet`,
    progress: (done: number) => `Buraxılıb: ${done} / 14`,
    toast: 'Dərman buraxıldı',
    warning: `Hələ buraxılmayıb: 1${NBSP}dərman`,
    line: ['Amoksisillin 250 mg', 'Seriya: L-100 · Son istifadə tarixi: 31.05.2027', `4${NBSP}tablet`],
    column: 'Xidmət və ya məhsul',
    remove: 'Çıxar: Müayinə',
    editable: 'Miqdar: Müayinə',
    refused: 'Dərmanı buraxmaq mümkün olmadı',
    invoiced: 'Qəbulun hesab-fakturası artıq rəsmiləşdirilib, ona heç nə əlavə etmək olmur.',
    cancelled: 'Resept ləğv edilib.',
    all: 'Dərmanın hamısı artıq buraxılıb.',
    batchGone: 'Başqa seriya seçin: bu seriyadan artıq istifadə etmək olmaz',
    tooMany: `Buraxılmamış miqdardan çox daxil etməyin: 14${NBSP}tablet`,
    tooManyNow: `Buraxılmamış miqdardan çox daxil etməyin: 2${NBSP}tablet`,
    beyondBatch: `Seriyanın qalığından çox daxil etməyin: 5${NBSP}tablet`,
    noNumber: 'Miqdarı daxil edin, məsələn 14',
    none: 'Yararlı seriya yoxdur',
    notSaved: 'Dəyişiklikləri yadda saxlamaq mümkün olmadı',
  },
  ru: {
    card: 'Рецепт',
    invoice: 'Счёт',
    name: 'Амоксициллин 250 mg',
    dispense: 'Отпустить',
    title: 'Отпуск',
    batch: 'Серия',
    quantity: 'Количество',
    options: ['L-100 · 31.05.2027', 'L-200 · 15.01.2028'],
    batchHint: `Срок годности: 31.05.2027 · Остаток: 86${NBSP}таблеток`,
    left: `Осталось отпустить: 14${NBSP}таблеток`,
    progress: (done: number) => `Отпущено: ${done} из 14`,
    toast: 'Препарат отпущен',
    warning: `Ещё не отпущено: 1${NBSP}препарат`,
    line: ['Амоксициллин 250 mg', 'Серия: L-100 · Срок годности: 31.05.2027', `4${NBSP}таблетки`],
    column: 'Услуга или товар',
    remove: 'Убрать: Осмотр',
    editable: 'Количество: Осмотр',
    refused: 'Не удалось отпустить препарат',
    invoiced: 'По приёму уже выставлен счёт, добавить в него ничего нельзя.',
    cancelled: 'Рецепт отменён.',
    all: 'Препарат уже отпущен полностью.',
    batchGone: 'Выберите другую серию: эту использовать больше нельзя',
    tooMany: `Введите не больше, чем осталось отпустить: 14${NBSP}таблеток`,
    tooManyNow: `Введите не больше, чем осталось отпустить: 2${NBSP}таблетки`,
    beyondBatch: `Введите не больше остатка серии: 5${NBSP}таблеток`,
    noNumber: 'Введите количество, например 14',
    none: 'Нет доступной серии',
    notSaved: 'Не удалось сохранить изменения',
  },
} as const satisfies Record<Language, unknown>

type Words = (typeof words)[Language]

/** The text of an element with its NBSPs, which Testing Library's own matchers turn into spaces. */
const shows = (element: HTMLElement, text: string) => waitFor(() => expect(element.textContent, text).toContain(text))

describe('dispensing on the visit page (#45, seam 3)', () => {
  beforeEach(async () => {
    fetchMock.mockReset()
    dismissToast()
    await act(() => setLanguage('en'))
  })

  /** The visit page with one issued prescription of 14 tablets, for the desk; the card and what the fake holds. */
  async function opened({
    language = 'en' as Language,
    who = desk(language),
    prescriptions = [issuedOf()] as Prescription[],
    invoice = null as ReturnType<typeof withService> | null,
    offered = lots,
  } = {}) {
    const { server, asked } = stub(fetchMock, prescriptions, who)
    server.lots = offered
    server.invoice = invoice
    server.services = [consultation]
    renderApp(`/visits/${visitId}`)
    const w = words[language]
    return { server, asked, w, region: await card(w.card), user: userEvent.setup() }
  }

  const open = async (user: UserEvent, region: HTMLElement, w: Words) => {
    await user.click(within(region).getByRole('button', { name: `${w.dispense}: ${w.name}` }))
    const dialog = await screen.findByRole('dialog', { name: w.title })
    await within(dialog).findByRole('combobox', { name: new RegExp(w.batch) })
    return dialog
  }
  const quantityIn = (dialog: HTMLElement, w: Words) =>
    within(dialog).getByRole('textbox', { name: new RegExp(w.quantity) }) as HTMLInputElement
  const batchIn = (dialog: HTMLElement, w: Words) =>
    within(dialog).getByRole('combobox', { name: new RegExp(w.batch) }) as HTMLSelectElement
  const type = async (user: UserEvent, field: HTMLElement, text: string) => {
    await user.clear(field)
    await user.type(field, text)
  }
  const press = (user: UserEvent, dialog: HTMLElement, w: Words) =>
    user.click(within(dialog).getByRole('button', { name: w.dispense }))
  const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

  for (const language of languages) {
    it(`${language}: the batch that expires first and what is left are offered; 4 of 14 are handed over, then the other 10, the invoice's line fixed and the warning gone`, async () => {
      const { w, region, user, asked } = await opened({ language, invoice: withService() })
      const invoice = await card(w.invoice)
      await shows(region, w.progress(0))
      await shows(invoice, w.warning)

      let dialog = await open(user, region, w)
      expect(within(dialog).getByText(w.name)).toBeTruthy()
      expect(batchIn(dialog, w).value).toBe(first.id)
      expect([...batchIn(dialog, w).options].map((option) => option.textContent)).toEqual(w.options)
      expect(quantityIn(dialog, w).value).toBe('14')
      await shows(dialog, w.batchHint)
      await shows(dialog, w.left)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await type(user, quantityIn(dialog, w), '4')
      await press(user, dialog, w)
      await closed()
      expect(await screen.findByText(w.toast)).toBeTruthy()
      expect(asked.at(-1)).toMatchObject({
        path: '*/lines/*/dispenses/*',
        ifMatch: null,
        body: { lotId: first.id, quantity: 4 },
      })
      await shows(region, w.progress(4))

      const table = within(invoice).getByRole('table')
      expect(within(table).getByRole('columnheader', { name: w.column })).toBeTruthy()
      for (const text of w.line) await shows(table, text)
      // Its quantity is text and it has no button, while the service beside it still has both.
      expect(within(table).getAllByRole('textbox')).toEqual([within(table).getByRole('textbox', { name: w.editable })])
      expect(within(table).getAllByRole('button')).toEqual([within(table).getByRole('button', { name: w.remove })])
      await shows(invoice, w.warning)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      dialog = await open(user, region, w)
      expect(quantityIn(dialog, w).value).toBe('10')
      await press(user, dialog, w)
      await closed()
      await shows(region, w.progress(14))
      expect(within(region).queryByRole('button')).toBeNull()
      await waitFor(() => expect(invoice.textContent).not.toContain(w.warning))
      // The button pressed is gone with the last of it: the card takes the focus.
      await waitFor(() => expect(screen.getByRole('group', { name: w.card })).toHaveFocus())
    }, 20_000)

    it(`${language}: what is typed is held to what is left and to what the batch holds`, async () => {
      const { w, region, user, asked } = await opened({ language })
      const dialog = await open(user, region, w)
      const quantity = quantityIn(dialog, w)
      for (const [typed, message] of [
        ['15', w.tooMany],
        ['9999999999', w.tooMany],
        ['', w.noNumber],
        ['0', w.noNumber],
      ] as const) {
        await user.clear(quantity)
        if (typed) await user.type(quantity, typed)
        await press(user, dialog, w)
        await shows(dialog, message)
        expect(quantity.getAttribute('aria-invalid')).toBe('true')
      }
      await type(user, quantity, '6')
      await user.selectOptions(batchIn(dialog, w), second.id)
      // Typed by hand, it stays when the batch changes, and the batch holds 5.
      expect(quantity.value).toBe('6')
      await press(user, dialog, w)
      await shows(dialog, w.beyondBatch)
      expect(asked).toEqual([])
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    }, 20_000)

    it(`${language}: each refusal of the record says why, against what the page has read again`, async () => {
      const { w, region, user, server } = await opened({ language })
      const colleague = (dispensed: number): Prescription => ({
        ...issuedOf(),
        lines: [{ ...amoxicillin, dispensed }],
      })
      const refuse = (rule: string, meanwhile: () => void) => {
        server.refuse = () => {
          server.refuse = undefined
          meanwhile()
          return problemAnswer(409, 'Refused by a rule of the record', rule)
        }
      }
      const dialog = await open(user, region, w)

      refuse('vetora.lot_not_usable', () => {
        server.lots = [second]
      })
      await press(user, dialog, w)
      await shows(dialog, w.batchGone)
      expect(batchIn(dialog, w).value).toBe('')
      await user.selectOptions(batchIn(dialog, w), second.id)
      expect(dialog.textContent).not.toContain(w.batchGone)

      await type(user, quantityIn(dialog, w), '5')
      refuse('vetora.stock_below_zero', () => {
        server.lots = [first]
      })
      await press(user, dialog, w)
      // Emptied by a colleague: only the batch is asked for again.
      await shows(dialog, w.batchGone)
      expect(quantityIn(dialog, w).getAttribute('aria-invalid')).not.toBe('true')
      expect(batchIn(dialog, w)).toHaveFocus()
      await user.selectOptions(batchIn(dialog, w), first.id)

      await type(user, quantityIn(dialog, w), '6')
      refuse('vetora.stock_below_zero', () => {
        server.lots = [{ ...first, onHand: 5 }]
      })
      await press(user, dialog, w)
      await shows(dialog, w.beyondBatch)

      await type(user, quantityIn(dialog, w), '4')
      refuse('vetora.more_than_prescribed', () => {
        server.prescriptions = [colleague(12)]
      })
      await press(user, dialog, w)
      await shows(dialog, w.tooManyNow)

      await type(user, quantityIn(dialog, w), '2')
      refuse('vetora.more_than_prescribed', () => {
        server.prescriptions = [colleague(14)]
      })
      await press(user, dialog, w)
      await shows(dialog, w.all)
      expect(within(dialog).queryByRole('button', { name: w.dispense })).toBeNull()
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      await user.keyboard('{Escape}')
      await closed()
    }, 20_000)

    it(`${language}: an invoice issued meanwhile is said, and said at once the next time, with nothing to press`, async () => {
      const { w, region, user, server } = await opened({ language })
      const dialog = await open(user, region, w)
      server.refuse = () => {
        server.refuse = undefined
        server.invoice = { ...withService(), status: 'issued', number: '41', issuedAt: '2026-10-27T05:40:00.000Z' }
        return problemAnswer(409, "The visit's invoice is issued", 'vetora.frozen_record')
      }
      await press(user, dialog, w)
      await shows(dialog, w.refused)
      await shows(dialog, w.invoiced)
      expect(within(dialog).queryByRole('button', { name: w.dispense })).toBeNull()
      // Opened again, it says so before anything is typed.
      await user.keyboard('{Escape}')
      await closed()
      await user.click(within(region).getByRole('button', { name: `${w.dispense}: ${w.name}` }))
      await shows(await screen.findByRole('dialog', { name: w.title }), w.invoiced)
      await user.keyboard('{Escape}')
    }, 20_000)
  }

  it.each(languages)('%s: a prescription cancelled by a colleague meanwhile says so', async (language) => {
    const { w, region, user, server } = await opened({ language })
    const dialog = await open(user, region, w)
    server.refuse = () => {
      server.refuse = undefined
      server.prescriptions = [
        prescriptionOf({
          ...issuedOf(),
          status: 'cancelled',
          version: 3,
          cancelledAt: '2026-10-27T05:40:00.000Z',
          cancelReason: 'Wrong medicine',
        }),
      ]
      return problemAnswer(409, 'Refused by a rule of the record', 'vetora.not_dispensable')
    }
    await press(user, dialog, w)
    await shows(dialog, w.cancelled)
    expect(within(dialog).queryByRole('button', { name: w.dispense })).toBeNull()
  })

  it.each(languages)('%s: with no usable batch the dialog says so', async (language) => {
    const { w, region, user } = await opened({ language, offered: [] })
    await user.click(within(region).getByRole('button', { name: `${w.dispense}: ${w.name}` }))
    const dialog = await screen.findByRole('dialog', { name: w.title })
    await shows(dialog, w.none)
    expect(within(dialog).queryByRole('button', { name: w.dispense })).toBeNull()
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  })

  it('until a quantity is typed it follows the batch: no more than the batch holds', async () => {
    const { w, region, user } = await opened({ offered: [second, first] })
    const dialog = await open(user, region, w)
    expect(quantityIn(dialog, w).value).toBe('5')
    await user.selectOptions(batchIn(dialog, w), first.id)
    expect(quantityIn(dialog, w).value).toBe('14')
    await user.selectOptions(batchIn(dialog, w), second.id)
    expect(quantityIn(dialog, w).value).toBe('5')
  })

  it('a lost answer is sent again as the same dispense; one changed after it went through asks to refresh, and is then another', async () => {
    const { w, region, user, server, asked } = await opened()
    const dialog = await open(user, region, w)
    await type(user, quantityIn(dialog, w), '4')
    server.loseAnswers = true
    server.loseInvoice = true
    await press(user, dialog, w)
    await shows(dialog, w.notSaved)
    server.loseAnswers = false
    server.loseInvoice = false

    await type(user, quantityIn(dialog, w), '5')
    await press(user, dialog, w)
    await shows(dialog, 'Someone else changed this while you were editing')
    // Dispense is off until Refresh, and Refresh then goes: the focus stays in the dialog through both.
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement))
    await user.click(within(dialog).getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: 'Refresh' })).toBeNull())
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    await press(user, dialog, w)
    await closed()
    await shows(region, w.progress(9))
    expect(asked.map((item) => item.body)).toEqual([4, 5, 5].map((quantity) => ({ lotId: first.id, quantity })))
  })

  it('a dispense whose answer was lost, and that emptied its batch, is not asked for again: the invoice shows it was done', async () => {
    const { w, region, user, server, asked } = await opened({ offered: [{ ...first, onHand: 4 }, second] })
    const dialog = await open(user, region, w)
    server.loseAnswers = true
    await press(user, dialog, w)
    await closed()
    expect(await screen.findByText(w.toast)).toBeTruthy()
    await shows(region, w.progress(4))
    expect(asked).toHaveLength(1)
  })

  it.each([
    ['az', 'Nəzarət olunan dərman', 'jurnalda sizin adınızla qeyd olunur'],
    ['ru', 'Контролируемый препарат', 'запись в журнале будет на ваше имя'],
    ['en', 'Controlled drug', 'it is entered in the register under your name'],
  ] as const)(
    '%s: a controlled medicine says so on its line and in the dialog, and the desk has no Dispense for it (RX-4, #55)',
    async (language, label, note) => {
      const [line] = issuedOf().lines
      const controlled = issuedOf({ lines: [{ ...line, isControlled: true } as Prescription['lines'][number]] })
      const atDesk = await opened({ language, prescriptions: [controlled] })
      await shows(atDesk.region, label)
      expect(within(atDesk.region).queryByRole('button')).toBeNull()
      cleanup()

      const assistant = meOf({ language, practice: { ...me.practice, roles: ['assistant'] } })
      const { w, region, user } = await opened({ language, who: assistant, prescriptions: [controlled] })
      const dialog = await open(user, region, w)
      await shows(dialog, note)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )

  it('a manager alone reads the progress, with nothing to press', async () => {
    const { region, w } = await opened({ who: desk('en', 'manager') })
    await shows(region, w.progress(0))
    expect(within(region).queryByRole('button')).toBeNull()
  })

  it('a line to buy at a pharmacy has neither progress nor Dispense, and is not waited for', async () => {
    const toBuy = { ...issuedOf(), lines: [{ ...amoxicillin, suppliedByClinic: false }] }
    const { region, w } = await opened({ prescriptions: [toBuy] })
    expect(within(region).queryByRole('button')).toBeNull()
    expect(region.textContent).not.toContain('dispensed')
    expect((await card(w.invoice)).textContent).not.toContain('Not yet dispensed')
  })

  it('once something was dispensed the vet can no longer cancel the prescription', async () => {
    const part = { ...issuedOf(), lines: [{ ...amoxicillin, dispensed: 4 }] }
    const { region } = await opened({ who: desk('en', 'veterinarian'), prescriptions: [part] })
    expect(within(region).queryByRole('button', { name: 'Cancel prescription' })).toBeNull()
    expect(within(region).getByRole('button', { name: 'New prescription' })).toBeTruthy()
  })
})
