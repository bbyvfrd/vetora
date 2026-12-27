import { getDefaultNormalizer, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ClientDebt, Invoice, Visit } from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { axeOptions, meOf, renderApp, stubApi, violationsOf } from '../test-support'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

/** What the money format puts between an amount and its currency, and between thousands (formats.md, Money). */
const NBSP = ' '
const me = meOf()
const practicePath = `/api/p/${me.practice.id}`
const visitId = '019a3f00-0000-7000-8000-0000000000f1'
const visitPath = `${practicePath}/visits/${visitId}`
const invoiceId = '019a3f00-0000-7000-8000-0000000001a1'
const paymentsPath = `${practicePath}/invoices/${invoiceId}/payments/`

/** A visit of Şəkər, owned by Aysel, who owes `owedMinor` across visits; completed unless it is a draft. */
function visitOf(status: Visit['status'], owedMinor: number | null): Visit {
  return {
    id: visitId,
    status,
    version: status === 'draft' ? 1 : 3,
    startedAt: '2026-10-27T05:05:00.000Z',
    finalisedAt: status === 'draft' ? null : '2026-10-27T05:35:00.000Z',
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
      alerts: [],
    },
    owner: {
      id: '019a3f00-0000-7000-8000-00000000c1e1',
      firstName: 'Aysel',
      lastName: 'Məmmədova',
      patronymic: null,
      phone: '050 123 45 67',
      balance: owedMinor === null ? null : { amountMinor: owedMinor, currency: 'AZN' },
    },
    note: {
      reasonForVisit: 'Yearly vaccination',
      anamnesis: '',
      examination: '',
      diagnosis: '',
      treatment: '',
      recommendations: '',
    },
    diagnoses: [],
    amendments: [],
  }
}

/** The visit's invoice of a consultation at 25,00 ₼ and a vaccination at 18,50 ₼, 43,50 ₼, with `paidMinor` paid. */
function invoiceOf(status: Invoice['status'], paidMinor = 0): Invoice {
  return {
    id: invoiceId,
    status,
    version: status === 'draft' ? 3 : 4,
    number: status === 'draft' ? null : '41',
    issuedAt: status === 'draft' ? null : '2026-10-27T05:40:00.000Z',
    visitId,
    patientId: '019a3f00-0000-7000-8000-0000000000e1',
    clientId: '019a3f00-0000-7000-8000-00000000c1e1',
    currency: 'AZN',
    lines: [
      {
        id: '019a3f00-0000-7000-8000-0000000001b1',
        kind: 'service',
        serviceId: '019a3f00-0000-7000-8000-0000000005e1',
        description: { az: 'Müayinə', ru: 'Осмотр', en: 'Consultation' },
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
      {
        id: '019a3f00-0000-7000-8000-0000000001b2',
        kind: 'service',
        serviceId: '019a3f00-0000-7000-8000-0000000005e2',
        description: { az: 'Peyvənd', ru: 'Вакцинация', en: 'Vaccination' },
        quantity: 1,
        unit: null,
        batches: [],
        available: null,
        productId: null,
        actId: null,
        unitPriceMinor: 1850,
        grossMinor: 1850,
        discount: null,
        totalMinor: 1850,
      },
    ],
    subtotalMinor: 4350,
    discount: null,
    totalMinor: 4350,
    paidMinor,
    remainderMinor: 4350 - paidMinor,
    replaces: null,
  }
}

/** The page's and the dialog's words in each language (the design system glossary and messages, through packages/i18n). */
const words = {
  az: {
    take: 'Ödəniş qəbul et',
    record: 'Ödənişi qeydə al',
    amount: 'Məbləğ, ₼',
    method: 'Ödəniş üsulu',
    cash: 'Nağd',
    card: 'Kart',
    transfer: 'Köçürmə',
    received: 'Alınan nağd pul, ₼',
    change: (amount: string) => `Qaytarılan məbləğ: ${amount.replace('.', ',')}${NBSP}₼`,
    receivedMin: (amount: string) => `${amount.replace('.', ',')}${NBSP}₼ məbləğindən az olmayan məbləğ daxil edin`,
    earlier: (amount: string) => `Əvvəlki hesab-fakturalar üzrə borc: ${amount.replace('.', ',')}${NBSP}₼`,
    all: (amount: string) => `Bütün borcu ödə: ${amount.replace('.', ',')}${NBSP}₼`,
    toEarlier: (amount: string) => `Əvvəlki hesab-fakturalara gedəcək: ${amount.replace('.', ',')}${NBSP}₼`,
    toPrepayment: (amount: string) => `Avans kimi qalacaq: ${amount.replace('.', ',')}${NBSP}₼`,
    prepayment: (amount: string) => `Avans: ${amount.replace('.', ',')}${NBSP}₼`,
    recorded: 'Ödəniş qeydə alındı',
    invoice: 'Hesab-faktura № 41',
    partlyPaid: 'Qismən ödənilib',
    paid: 'Ödənilib',
    complete: 'Qəbulu tamamla',
    cancel: 'Qəbulu ləğv et',
    typed: (amount: string) => amount.replace('.', ','),
    owes: (amount: string) => `Borc: ${amount.replace('.', ',')}${NBSP}₼`,
    positive: '0-dan böyük məbləğ daxil edin',
    format: 'Məbləği manatla daxil edin, məsələn 25,50',
  },
  ru: {
    take: 'Принять оплату',
    record: 'Провести оплату',
    amount: 'Сумма, ₼',
    method: 'Способ оплаты',
    cash: 'Наличные',
    card: 'Карта',
    transfer: 'Перевод',
    received: 'Получено наличными, ₼',
    change: (amount: string) => `Сдача: ${amount.replace('.', ',')}${NBSP}₼`,
    receivedMin: (amount: string) => `Введите не меньше ${amount.replace('.', ',')}${NBSP}₼`,
    earlier: (amount: string) => `Долг по прежним счетам: ${amount.replace('.', ',')}${NBSP}₼`,
    all: (amount: string) => `Оплатить весь долг: ${amount.replace('.', ',')}${NBSP}₼`,
    toEarlier: (amount: string) => `На прежние счета пойдёт: ${amount.replace('.', ',')}${NBSP}₼`,
    toPrepayment: (amount: string) => `Останется предоплатой: ${amount.replace('.', ',')}${NBSP}₼`,
    prepayment: (amount: string) => `Предоплата: ${amount.replace('.', ',')}${NBSP}₼`,
    recorded: 'Оплата принята',
    invoice: 'Счёт № 41',
    partlyPaid: 'Оплачен частично',
    paid: 'Оплачен',
    complete: 'Завершить приём',
    cancel: 'Отменить приём',
    typed: (amount: string) => amount.replace('.', ','),
    owes: (amount: string) => `Долг: ${amount.replace('.', ',')}${NBSP}₼`,
    positive: 'Введите сумму больше 0',
    format: 'Введите сумму в манатах, например 25,50',
  },
  en: {
    take: 'Take payment',
    record: 'Record payment',
    amount: 'Amount, AZN',
    method: 'Payment method',
    cash: 'Cash',
    card: 'Card',
    transfer: 'Bank transfer',
    received: 'Cash received, AZN',
    change: (amount: string) => `Change: AZN${NBSP}${amount}`,
    receivedMin: (amount: string) => `Enter at least AZN${NBSP}${amount}`,
    earlier: (amount: string) => `Owed on earlier invoices: AZN${NBSP}${amount}`,
    all: (amount: string) => `Pay all that is owed: AZN${NBSP}${amount}`,
    toEarlier: (amount: string) => `Goes to earlier invoices: AZN${NBSP}${amount}`,
    toPrepayment: (amount: string) => `Stays as a prepayment: AZN${NBSP}${amount}`,
    prepayment: (amount: string) => `Prepayment: AZN${NBSP}${amount}`,
    recorded: 'Payment recorded',
    invoice: 'Invoice No. 41',
    partlyPaid: 'Partly paid',
    paid: 'Paid',
    complete: 'Complete visit',
    cancel: 'Cancel visit',
    typed: (amount: string) => amount,
    owes: (amount: string) => `Balance due: AZN${NBSP}${amount}`,
    positive: 'Enter an amount greater than 0',
    format: 'Enter the amount in manat, such as 25.50',
  },
} as const satisfies Record<Language, unknown>

/**
 * The visit page's routes with the invoice and the owner's balance kept as the API keeps them: a payment, taken
 * against the invoice's version, issues a draft and pays it down, and the owner owes the rest. `refuse` answers the
 * payment as the API does when less is owed than asked.
 */
function stubPaymentApi(
  server: { visit: Visit; invoice: Invoice; refuse?: Invoice; debt?: Partial<ClientDebt>; fail?: () => Response },
  language: Language,
) {
  const ifMatches: (string | null)[] = []
  const asked = stubApi(fetchMock, {
    // The login's language, which the app follows once signed in.
    'GET /api/me': () => Response.json(meOf({ language })),
    [`GET ${practicePath}/visits`]: () => Response.json({ day: '2026-10-27', visits: [] }),
    [`GET ${visitPath}`]: () => Response.json(server.visit),
    [`GET ${visitPath}/observations`]: () => Response.json({ observations: [] }),
    [`GET ${practicePath}/patients/${server.visit.patient.id}/files`]: () => Response.json({ files: [] }),
    [`GET ${practicePath}/documents`]: () => Response.json({ documents: [] }),
    [`GET ${practicePath}/patients/${server.visit.patient.id}/last-weight`]: () => Response.json({ lastWeight: null }),
    [`GET ${visitPath}/prescriptions`]: () => Response.json({ prescriptions: [] }),
    [`GET ${visitPath}/administrations`]: () => Response.json({ administrations: [] }),
    [`GET ${visitPath}/recheck`]: () => Response.json({ recheck: null }),
    [`GET ${practicePath}/products`]: () => Response.json({ products: [] }),
    [`GET ${visitPath}/invoice`]: () => Response.json({ invoice: server.invoice }),
    [`GET ${practicePath}/services`]: () => Response.json({ services: [] }),
    [`GET ${practicePath}/clients/${server.visit.owner.id}/debt`]: () =>
      Response.json({
        unpaid:
          server.invoice.status === 'issued' && server.invoice.remainderMinor > 0
            ? [
                {
                  invoiceId,
                  visitId,
                  number: '41',
                  issuedAt: '2026-10-27T05:40:00.000Z',
                  remainderMinor: server.invoice.remainderMinor,
                },
              ]
            : [],
        prepaymentMinor: 0,
        held: [],
        currency: 'AZN',
        ...server.debt,
      }),
    [`PUT ${paymentsPath}*`]: (body) => {
      if (server.fail) return server.fail()
      if (server.refuse) {
        server.invoice = server.refuse
        return Response.json(
          {
            type: 'about:blank',
            title: 'What the client owes changed since it was read',
            status: 409,
            errors: [{ path: ['owedMinor'], code: 'debt_changed', message: 'Read what the client owes again' }],
          },
          { status: 409, headers: { 'content-type': 'application/problem+json' } },
        )
      }
      const { amountMinor } = body as { amountMinor: number }
      const paid = Math.min(4350, server.invoice.paidMinor + amountMinor)
      server.invoice = { ...invoiceOf('issued', paid), version: server.invoice.status === 'draft' ? 4 : 4 }
      server.visit = visitOf(server.visit.status, 4350 - paid)
      return Response.json(server.invoice, { headers: { etag: `"${server.invoice.version}"` } })
    },
  })
  const routed = fetchMock.getMockImplementation()
  if (!routed) throw new Error('stubApi answers through the mock implementation')
  fetchMock.mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(String(input), init)
    if (request.method === 'PUT') ifMatches.push(request.headers.get('if-match'))
    return routed(input, init)
  })
  const payments = () => asked.filter((request) => request.method === 'PUT' && request.path.startsWith(paymentsPath))
  return { payments, ifMatches }
}

/** The patient header, found by the patient's name, its h1. */
const header = () => screen.getByRole('heading', { level: 1, name: 'Şəkər' }).closest('header') as HTMLElement

/** The header once the visit has loaded. */
const loadedHeader = async () => {
  await screen.findByRole('heading', { level: 1, name: 'Şəkər' })
  return header()
}

/** The dialog, once open. */
const dialogNamed = (title: string) => screen.findByRole('dialog', { name: title })

/** Text as written: the default matcher folds the money format's no-break spaces into plain ones. */
const asWritten = { normalizer: getDefaultNormalizer({ collapseWhitespace: false }) }

describe('Take payment on the visit page (#26, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    setLanguage('az')
    dismissToast()
  })

  it.each(languages)(
    'in %s: the dialog prefills what is owed, a smaller amount is a part payment, and Balance due beside the owner follows; axe finds no violation',
    async (language) => {
      const server = { visit: visitOf('finalised', 4350), invoice: invoiceOf('issued') }
      const { payments, ifMatches } = stubPaymentApi(server, language)
      setLanguage(language)
      const user = userEvent.setup()
      renderApp(`/visits/${visitId}`)
      const expected = words[language]

      // Completed: Take payment is the header's one action, its primary one; the owner owes the invoice.
      const take = await within(await loadedHeader()).findByRole('button', { name: expected.take })
      expect(take).toHaveClass('vt-btn-primary')
      expect(within(header()).getByText(expected.owes('43.50'), asWritten)).toBeInTheDocument()

      await user.click(take)
      const dialog = await dialogNamed(expected.take)
      const amount = await within(dialog).findByRole('textbox', { name: expected.amount })
      expect(amount).toHaveValue(expected.typed('43.50'))
      expect(within(dialog).getByText(expected.owes('43.50'), asWritten)).toBeInTheDocument()
      expect(within(dialog).getByRole('group', { name: expected.method })).toBeInTheDocument()
      expect(within(dialog).getByRole('radio', { name: expected.cash })).toBeChecked()
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await user.clear(amount)
      await user.type(amount, expected.typed('10.5'))
      await user.click(within(dialog).getByRole('button', { name: expected.record }))

      expect(await screen.findByText(expected.recorded)).toBeInTheDocument()
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(payments().map((request) => request.body)).toEqual([
        { amountMinor: 1050, method: 'cash', receivedMinor: null, owedMinor: 4350, fiscalReceiptNumber: null },
      ])
      expect(ifMatches).toEqual(['"4"'])
      // The card says what was paid under its title, and the header the rest owed.
      const card = screen.getByRole('region', { name: expected.invoice })
      expect(within(card).getByText(expected.partlyPaid, { selector: 'p' })).toBeInTheDocument()
      await waitFor(() => expect(within(header()).getByText(expected.owes('33.00'), asWritten)).toBeInTheDocument())
      expect(within(header()).getByRole('button', { name: expected.take })).toBeInTheDocument()
    },
  )

  it.each(languages)(
    'in %s: zero and what is not an amount are refused under the field, and nothing is sent',
    async (language) => {
      const server = { visit: visitOf('finalised', 4350), invoice: invoiceOf('issued') }
      const { payments } = stubPaymentApi(server, language)
      setLanguage(language)
      const user = userEvent.setup()
      renderApp(`/visits/${visitId}`)
      const expected = words[language]

      await user.click(await within(await loadedHeader()).findByRole('button', { name: expected.take }))
      const dialog = await dialogNamed(expected.take)
      const amount = await within(dialog).findByRole('textbox', { name: expected.amount })
      const record = within(dialog).getByRole('button', { name: expected.record })

      for (const [typed, error] of [
        ['0', expected.positive],
        [expected.typed('12.345'), expected.format],
        ['abc', expected.format],
      ] as const) {
        await user.clear(amount)
        await user.type(amount, typed)
        await user.click(record)
        await waitFor(() => expect(within(dialog).getByText(error, asWritten)).toBeInTheDocument())
        expect(amount).toHaveAttribute('aria-invalid', 'true')
      }
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      expect(payments()).toEqual([])
    },
  )

  it.each(languages)(
    'in %s (#61): the dialog says what goes to earlier invoices and what stays as a Prepayment, fills in the whole debt, and shows the change; axe finds no violation',
    async (language) => {
      const older = { visitId: null, number: '40', issuedAt: '2026-10-01T06:00:00.000Z' }
      const server = {
        visit: visitOf('finalised', 9350),
        invoice: invoiceOf('issued'),
        debt: {
          unpaid: [
            { ...older, invoiceId: '019a3f00-0000-7000-8000-0000000001a0', remainderMinor: 6000 },
            { ...older, invoiceId, remainderMinor: 4350 },
          ],
          prepaymentMinor: 1000,
        },
      }
      const { payments } = stubPaymentApi(server, language)
      setLanguage(language)
      const user = userEvent.setup()
      renderApp(`/visits/${visitId}`)
      const w = words[language]
      await user.click(await within(await loadedHeader()).findByRole('button', { name: w.take }))
      const dialog = within(await dialogNamed(w.take))
      const says = (text: string) => dialog.queryByText(text, asWritten)

      // What was paid ahead settles this invoice first.
      const amount = await dialog.findByRole('textbox', { name: w.amount })
      expect(amount).toHaveValue(w.typed('33.50'))
      expect(says(w.prepayment('10.00'))).toBeInTheDocument()
      expect(says(w.earlier('60.00'))).toBeInTheDocument()
      expect(says(w.toEarlier('0.50'))).toBeNull()
      await user.clear(amount)
      await user.type(amount, w.typed('34'))
      expect(says(w.toEarlier('0.50'))).toBeInTheDocument()

      await user.click(dialog.getByRole('button', { name: w.all('93.50') }))
      expect(amount).toHaveValue(w.typed('93.50'))
      expect(says(w.toEarlier('60.00'))).toBeInTheDocument()
      expect(says(w.toPrepayment('6.50'))).toBeNull()
      await user.clear(amount)
      await user.type(amount, '100')
      expect(says(w.toPrepayment('6.50'))).toBeInTheDocument()

      const received = dialog.getByRole('textbox', { name: w.received })
      await user.type(received, '50')
      await user.click(dialog.getByRole('button', { name: w.record }))
      await waitFor(() => expect(says(w.receivedMin('100.00'))).toBeInTheDocument())
      await user.clear(received)
      await user.type(received, '120')
      expect(says(w.change('20.00'))).toBeInTheDocument()
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      // Only cash is handed over.
      await user.click(dialog.getByRole('radio', { name: w.transfer }))
      expect(dialog.queryByRole('textbox', { name: w.received })).toBeNull()
      await user.click(dialog.getByRole('radio', { name: w.cash }))
      await user.click(dialog.getByRole('button', { name: w.record }))
      await waitFor(() =>
        expect(payments().map((request) => request.body)).toEqual([
          { amountMinor: 10_000, method: 'cash', receivedMinor: 12_000, owedMinor: 9350, fiscalReceiptNumber: null },
        ]),
      )
    },
  )

  it('who paid ahead reads as a Prepayment beside the owner (#61)', async () => {
    stubPaymentApi({ visit: visitOf('finalised', -1000), invoice: invoiceOf('issued', 4350) }, 'en')
    setLanguage('en')
    renderApp(`/visits/${visitId}`)
    expect(within(await loadedHeader()).getByText(words.en.prepayment('10.00'), asWritten)).toBeInTheDocument()
  })

  /** Opens the dialog of an English page, its amount field ready. */
  async function opened(server: Parameters<typeof stubPaymentApi>[0]) {
    const { payments } = stubPaymentApi(server, 'en')
    setLanguage('en')
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    await user.click(await within(await loadedHeader()).findByRole('button', { name: words.en.take }))
    const dialog = within(await dialogNamed(words.en.take))
    const amount = await dialog.findByRole('textbox', { name: words.en.amount })
    return { user, dialog, amount, payments }
  }

  it('a draft the Prepayment covers says that issuing it is enough (#61)', async () => {
    const { dialog, amount } = await opened({
      visit: visitOf('draft', -14_000),
      invoice: invoiceOf('draft'),
      debt: { prepaymentMinor: 14_000 },
    })
    expect(amount).toHaveValue('')
    expect(dialog.getByText('The prepayment covers this invoice in full. Issuing it is enough.')).toBeInTheDocument()
  })

  it('a draft that corrects an invoice asks for what is not held for it, whatever else is owed (#63)', async () => {
    const earlier = {
      invoiceId: '019a3f00-0000-7000-8000-0000000001a9',
      visitId: null,
      number: '12',
      issuedAt: '2026-10-20T05:40:00.000Z',
      remainderMinor: 1000,
    }
    const { user, dialog, amount, payments } = await opened({
      visit: visitOf('draft', -1000),
      invoice: invoiceOf('draft'),
      debt: { unpaid: [earlier], held: [{ invoiceId, amountMinor: 2000 }] },
    })
    expect(amount).toHaveValue('23.50')
    expect(dialog.getByText('Held for the invoice being corrected: AZN 20.00')).toBeInTheDocument()
    expect(dialog.getByText(words.en.earlier('10.00'), asWritten)).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: words.en.record }))
    await waitFor(() => expect(payments()).toHaveLength(1))
    expect(payments()[0]?.body).toMatchObject({ amountMinor: 2350, owedMinor: 3350 })
  })

  it('counts what a colleague took since the card was read (#61)', async () => {
    const { dialog, amount } = await opened({
      visit: visitOf('finalised', 4350),
      invoice: invoiceOf('issued'),
      debt: {
        unpaid: [{ invoiceId, visitId, number: '41', issuedAt: '2026-10-27T05:40:00.000Z', remainderMinor: 1350 }],
      },
    })
    expect(amount).toHaveValue('13.50')
    expect(dialog.getByText(words.en.owes('13.50'), asWritten)).toBeInTheDocument()
  })

  it('a try whose answer was lost, then another amount: says the payment is already recorded, and Refresh shows it (#61)', async () => {
    const server: Parameters<typeof stubPaymentApi>[0] = {
      visit: visitOf('finalised', 4350),
      invoice: invoiceOf('issued'),
      fail: () => new Response(null, { status: 502 }),
    }
    const { user, dialog, amount } = await opened(server)
    await user.clear(amount)
    await user.type(amount, '20')
    await user.click(dialog.getByRole('button', { name: words.en.record }))
    expect(await dialog.findByText('The changes could not be saved')).toBeInTheDocument()

    server.invoice = invoiceOf('issued', 2000)
    server.fail = () =>
      Response.json(
        {
          type: 'about:blank',
          title: 'The payment id is another payment',
          status: 409,
          errors: [{ path: ['paymentId'], code: 'payment_taken', message: 'A payment was recorded under this id' }],
        },
        { status: 409, headers: { 'content-type': 'application/problem+json' } },
      )
    await user.clear(amount)
    await user.type(amount, '30')
    await user.click(dialog.getByRole('button', { name: words.en.record }))
    expect(await dialog.findByText('This payment is already recorded')).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const card = screen.getByRole('region', { name: words.en.invoice })
    await waitFor(() => expect(within(card).getByText(words.en.partlyPaid, { selector: 'p' })).toBeInTheDocument())
  })

  it('an amount typed in stays when the debt changed, and more than one payment can be is refused (#61)', async () => {
    const { user, dialog, amount, payments } = await opened({
      visit: visitOf('finalised', 4350),
      invoice: invoiceOf('issued'),
      refuse: invoiceOf('issued', 1000),
    })
    await user.clear(amount)
    await user.type(amount, '1000000.01')
    await user.click(dialog.getByRole('button', { name: words.en.record }))
    expect(await dialog.findByText(`Enter no more than AZN${NBSP}1,000,000.00`, asWritten)).toBeInTheDocument()
    expect(payments()).toEqual([])
    await user.clear(amount)
    await user.type(amount, '30')
    await user.click(dialog.getByRole('button', { name: words.en.record }))
    expect(await dialog.findByText('What the client owes has changed')).toBeInTheDocument()
    expect(dialog.getByText(words.en.owes('33.50'), asWritten)).toBeInTheDocument()
    expect(amount).toHaveValue('30')
  })

  it('on a draft visit Take payment is a secondary action beside Complete visit; paying the whole by card issues the invoice, paid', async () => {
    const server = { visit: visitOf('draft', null), invoice: invoiceOf('draft') }
    const { payments, ifMatches } = stubPaymentApi(server, 'en')
    setLanguage('en')
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    const expected = words.en

    const take = await within(await loadedHeader()).findByRole('button', { name: expected.take })
    expect(take).not.toHaveClass('vt-btn-primary')
    expect(
      within(header())
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual([expected.cancel, expected.take, expected.complete])
    // Nothing charged yet: no Balance due beside the owner.
    expect(within(header()).queryByText(/Balance due/)).toBeNull()

    await user.click(take)
    const dialog = await dialogNamed(expected.take)
    await user.click(await within(dialog).findByRole('radio', { name: expected.card }))
    await user.click(within(dialog).getByRole('button', { name: expected.record }))

    expect(await screen.findByText(expected.recorded)).toBeInTheDocument()
    expect(payments().map((request) => request.body)).toEqual([
      { amountMinor: 4350, method: 'card', receivedMinor: null, owedMinor: 4350, fiscalReceiptNumber: null },
    ])
    expect(ifMatches).toEqual(['"3"'])
    const card = await screen.findByRole('region', { name: expected.invoice })
    expect(within(card).getByText(expected.paid, { selector: 'p' })).toBeInTheDocument()
    // Nothing is owed: Take payment is gone, and so is Balance due.
    await waitFor(() => expect(within(header()).queryByRole('button', { name: expected.take })).toBeNull())
    expect(within(header()).queryByText(/Balance due/)).toBeNull()
  })

  it.each([
    ['part of it', 2350, '20.00', '20.00'],
    ['all of it', 4350, '0.00', ''],
  ])(
    'when another payment of %s came first, the dialog stays and the refusal says how much is owed now',
    async (_what, paidFirst, owedNow, typed) => {
      const server = {
        visit: visitOf('finalised', 4350),
        invoice: invoiceOf('issued'),
        refuse: invoiceOf('issued', paidFirst),
      }
      stubPaymentApi(server, 'en')
      setLanguage('en')
      const user = userEvent.setup()
      renderApp(`/visits/${visitId}`)
      const expected = words.en

      await user.click(await within(await loadedHeader()).findByRole('button', { name: expected.take }))
      const dialog = await dialogNamed(expected.take)
      await user.click(await within(dialog).findByRole('button', { name: expected.record }))

      expect(await within(dialog).findByText('What the client owes has changed')).toBeInTheDocument()
      expect(within(dialog).getByText(expected.owes(owedNow), asWritten)).toBeInTheDocument()
      expect(within(dialog).getByRole('textbox', { name: expected.amount })).toHaveValue(typed)
      expect(screen.queryByText(expected.recorded)).toBeNull()
    },
  )
})
