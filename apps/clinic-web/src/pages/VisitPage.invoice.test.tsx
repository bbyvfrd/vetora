import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DiscountChange, Invoice, InvoiceCorrection, SaleProducts, Services, Visit } from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { axeOptions, meOf, problemAnswer, renderApp, stubApi, violationsOf } from '../test-support'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

/** What the money format puts between an amount and its currency (formats.md, Money). */
const NBSP = ' '
const me = meOf()
const practicePath = `/api/p/${me.practice.id}`
const visitId = '019a3f00-0000-7000-8000-0000000000f1'
const visitPath = `${practicePath}/visits/${visitId}`

/** A draft visit of Şəkər, owned by Aysel, started by Leyla at 09:05 in Baku. */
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
    alerts: [],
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
  diagnoses: [],
  amendments: [],
}

/** The price list: a consultation at 25,00 ₼ and a vaccination at 18,50 ₼, in minor units. */
const services: Services['services'] = [
  {
    id: '019a3f00-0000-7000-8000-0000000005e1',
    names: { az: 'Müayinə', ru: 'Осмотр', en: 'Consultation' },
    category: 'consultation',
    priceMinor: 2500,
    currency: 'AZN',
  },
  {
    id: '019a3f00-0000-7000-8000-0000000005e2',
    names: { az: 'Peyvənd', ru: 'Вакцинация', en: 'Vaccination' },
    category: 'procedure',
    priceMinor: 1850,
    currency: 'AZN',
  },
]

/** What the clinic has: one product to sell, and one that is only dispensed (#77). */
const [brush, antibiotic] = [
  { id: '019a3f00-0000-7000-8000-0000000005f1', en: 'Brush', needsPrescription: false },
  { id: '019a3f00-0000-7000-8000-0000000005f2', en: 'Antibiotic', needsPrescription: true },
].map(({ en, ...item }) => ({
  ...item,
  names: { az: null, ru: null, en },
  strength: null,
  unit: 'piece' as const,
  priceMinor: 900,
  currency: 'AZN' as const,
  onHand: 4,
})) as [SaleProducts['products'][number], SaleProducts['products'][number]]

/** The card's words in each language (the design system glossary and messages, through packages/i18n). */
const words = {
  az: {
    invoice: 'Hesab-faktura',
    numbered: 'Hesab-faktura № 41',
    draft: 'Qaralama',
    unpaid: 'Ödənilməyib',
    addService: 'Xidmət və ya məhsul əlavə et',
    issue: 'Hesab-fakturanı rəsmiləşdir',
    issued: 'Hesab-faktura rəsmiləşdirildi',
    empty: 'Hələ xidmət əlavə edilməyib',
    columns: ['Xidmət və ya məhsul', 'Miqdar', 'Qiymət, ₼', 'Məbləğ, ₼'],
    quantity: 'Miqdar',
    remove: 'Çıxar',
    total: 'Cəmi',
    paid: 'Ödənilib',
    balanceDue: 'Borc',
    search: ['müa', 'peyv'],
    names: ['Müayinə', 'Peyvənd'],
    prices: [`25,00${NBSP}₼`, `18,50${NBSP}₼`],
    money: (amount: string) => `${amount}${NBSP}₼`,
    cell: (amount: string) => amount.replace('.', ','),
    cancel: 'Qəbulu ləğv et',
    cancelRefused: 'Qəbulu ləğv etmək mümkün olmadı',
  },
  ru: {
    invoice: 'Счёт',
    numbered: 'Счёт № 41',
    draft: 'Черновик',
    unpaid: 'Не оплачен',
    addService: 'Добавить услугу или товар',
    issue: 'Выставить счёт',
    issued: 'Счёт выставлен',
    empty: 'Услуги ещё не добавлены',
    columns: ['Услуга или товар', 'Количество', 'Цена, ₼', 'Сумма, ₼'],
    quantity: 'Количество',
    remove: 'Убрать',
    total: 'Итого',
    paid: 'Оплачено',
    balanceDue: 'Долг',
    search: ['осм', 'вакц'],
    names: ['Осмотр', 'Вакцинация'],
    prices: [`25,00${NBSP}₼`, `18,50${NBSP}₼`],
    money: (amount: string) => `${amount}${NBSP}₼`,
    cell: (amount: string) => amount.replace('.', ','),
    cancel: 'Отменить приём',
    cancelRefused: 'Не удалось отменить приём',
  },
  en: {
    invoice: 'Invoice',
    numbered: 'Invoice No. 41',
    draft: 'Draft',
    unpaid: 'Unpaid',
    addService: 'Add a service or product',
    issue: 'Issue invoice',
    issued: 'Invoice issued',
    empty: 'No services added yet',
    columns: ['Service or product', 'Quantity', 'Price, AZN', 'Amount, AZN'],
    quantity: 'Quantity',
    remove: 'Remove',
    total: 'Total',
    paid: 'Paid',
    balanceDue: 'Balance due',
    search: ['cons', 'vacc'],
    names: ['Consultation', 'Vaccination'],
    prices: [`AZN${NBSP}25.00`, `AZN${NBSP}18.50`],
    money: (amount: string) => `AZN${NBSP}${amount}`,
    cell: (amount: string) => amount,
    cancel: 'Cancel visit',
    cancelRefused: 'The visit could not be cancelled',
  },
} as const satisfies Record<Language, unknown>

/** A line of a service as the API answers it. */
const lineOf = (id: string, serviceId: string, quantity: number) => {
  const service = services.find((item) => item.id === serviceId)
  if (!service) throw new Error('no such service')
  return {
    id,
    kind: 'service' as const,
    serviceId,
    description: service.names,
    quantity,
    unit: null,
    batches: [],
    available: null,
    productId: null,
    actId: null,
    unitPriceMinor: service.priceMinor,
    grossMinor: Math.round(quantity * service.priceMinor),
    discount: null,
    totalMinor: Math.round(quantity * service.priceMinor),
  }
}

/**
 * A fake of the invoice routes, enough to answer the card as the API would: the draft created with its line, lines
 * added, a quantity set, a line removed and the invoice issued, each against the version in If-Match (412 when stale)
 * and each answering the invoice as it then stands. Its totals are the API's sums, worked out here from the lines.
 */
function stubInvoiceApi(initial: Invoice | null = null, who = me) {
  const server = {
    invoice: initial,
    /** The one a correction left void (#63). */
    voided: null as Invoice | null,
    stale: false,
    cancel: () => Response.json({ version: 2 }) as Response,
  }
  const answer = () => {
    const invoice = server.invoice as Invoice
    const totalMinor = invoice.lines.reduce((sum, line) => sum + line.totalMinor, 0)
    invoice.totalMinor = totalMinor
    invoice.remainderMinor = totalMinor
    return Response.json(invoice, { headers: { etag: `"${invoice.version}"` } })
  }
  stubApi(fetchMock, {
    'GET /api/me': () => Response.json(who),
    [`GET ${practicePath}/visits`]: () => Response.json({ day: '2026-10-27', visits: [] }),
    [`GET ${visitPath}`]: () => Response.json(visit),
    [`GET ${visitPath}/observations`]: () => Response.json({ observations: [] }),
    [`GET ${practicePath}/patients/${visit.patient.id}/files`]: () => Response.json({ files: [] }),
    [`GET ${practicePath}/documents`]: () => Response.json({ documents: [] }),
    [`GET ${practicePath}/patients/${visit.patient.id}/last-weight`]: () => Response.json({ lastWeight: null }),
    [`GET ${visitPath}/prescriptions`]: () => Response.json({ prescriptions: [] }),
    [`GET ${visitPath}/administrations`]: () => Response.json({ administrations: [] }),
    [`GET ${visitPath}/recheck`]: () => Response.json({ recheck: null }),
    [`GET ${practicePath}/products`]: () => Response.json({ products: [] }),
    [`GET ${visitPath}/invoice`]: () => Response.json({ invoice: server.invoice }),
    [`GET ${practicePath}/sales/products`]: () => Response.json({ products: [brush, antibiotic] }),
    [`GET ${practicePath}/services`]: () => Response.json({ services }),
    [`POST ${visitPath}/cancel`]: () => server.cancel(),
  })
  const routed = fetchMock.getMockImplementation()
  if (!routed) throw new Error('stubApi answers through the mock implementation')
  const asked: { method: string; path: string; ifMatch: string | null; body: unknown }[] = []
  fetchMock.mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(String(input), init)
    const path = new URL(request.url).pathname
    if (!path.startsWith(`${practicePath}/invoices/`)) return routed(input, init)
    const text = await request.text()
    const body = (text ? JSON.parse(text) : undefined) as Record<string, unknown> | undefined
    const ifMatch = request.headers.get('if-match')
    asked.push({ method: request.method, path, ifMatch, body })
    const [invoiceId, , lineId, verb] = path.slice(`${practicePath}/invoices/`.length).split('/')
    if (!server.invoice) {
      const line = body?.line as { id: string; serviceId: string; quantity: number }
      server.invoice = {
        id: invoiceId as string,
        status: 'draft',
        version: 1,
        number: null,
        issuedAt: null,
        visitId: body?.visitId as string,
        patientId: body?.patientId as string,
        clientId: body?.clientId as string,
        currency: 'AZN',
        lines: [lineOf(line.id, line.serviceId, line.quantity)],
        subtotalMinor: 0,
        discount: null,
        totalMinor: 0,
        paidMinor: 0,
        remainderMinor: 0,
        replaces: null,
      }
      return answer()
    }
    const invoice = server.invoice
    if (request.method === 'GET') {
      return server.voided ? Response.json(server.voided) : problemAnswer(404, 'No such invoice')
    }
    if (server.stale || ifMatch !== `"${invoice.version}"`)
      return problemAnswer(412, 'The invoice changed since it was read')
    invoice.version += 1
    if (path.endsWith('/discount')) {
      discount(invoice, verb === 'discount' ? lineId : undefined, body as DiscountChange)
    } else if (path.endsWith('/issue')) {
      invoice.status = 'issued'
      invoice.number = '41'
      invoice.issuedAt = '2026-10-27T05:40:00.000Z'
    } else if (path.endsWith('/correct')) {
      const { id, reason } = body as InvoiceCorrection
      server.voided = { ...invoice, status: 'void', paidMinor: 0, remainderMinor: invoice.totalMinor }
      server.invoice = {
        ...invoice,
        id,
        status: 'draft',
        version: 1,
        number: null,
        issuedAt: null,
        paidMinor: 0,
        replaces: { id: invoice.id, number: '41', reason },
      }
    } else if (verb === 'quantity') {
      const line = invoice.lines.find((item) => item.id === lineId)
      if (line) Object.assign(line, lineOf(line.id, line.serviceId as string, body?.quantity as number))
    } else if (verb === 'remove') {
      invoice.lines = invoice.lines.filter((item) => item.id !== lineId)
    } else if (body?.productId) {
      const { id, names, unit, priceMinor } = brush
      const line = lineOf(lineId as string, services[0]?.id as string, 1)
      const price = { unitPriceMinor: priceMinor, grossMinor: priceMinor, totalMinor: priceMinor }
      invoice.lines.push({ ...line, ...price, kind: 'sale', serviceId: null, productId: id, description: names, unit })
    } else {
      invoice.lines.push(lineOf(lineId as string, body?.serviceId as string, body?.quantity as number))
    }
    return answer()
  })
  return { server, asked }
}

/** What the API makes of a discount: on one line, or on them all, whose own are then gone. */
function discount(invoice: Invoice, lineId: string | undefined, { discount: given }: DiscountChange) {
  const offOf = (gross: number) =>
    given?.type === 'percent' ? Math.round((gross * given.percent) / 100) : (given?.amountMinor ?? 0)
  const shown = (gross: number) =>
    given && {
      percent: given.type === 'percent' ? given.percent : null,
      amountMinor: offOf(gross),
      reason: given.reason,
    }
  if (!lineId) {
    invoice.subtotalMinor = invoice.lines.reduce((sum, line) => sum + line.grossMinor, 0)
    invoice.discount = shown(invoice.subtotalMinor)
  }
  for (const line of invoice.lines) {
    if (lineId && line.id !== lineId) continue
    line.discount = lineId ? shown(line.grossMinor) : null
    line.totalMinor = line.grossMinor - offOf(line.grossMinor)
  }
}

/** The card, once it has loaded: the region its title names, holding the table (the loading card has none). */
const card = (title: string) =>
  waitFor(() => {
    const region = screen.getByRole('region', { name: title })
    within(region).getByRole('table')
    return region
  })

/** The table's lines as a person reads them: name, quantity as typed, price and amount. */
function linesOf(region: HTMLElement) {
  const table = within(region).getByRole('table')
  return within(table)
    .getAllByRole('row')
    .filter((row) => row.parentElement?.tagName === 'TBODY')
    .map((row) => [
      within(row).getByRole('rowheader').textContent,
      ...within(row)
        .getAllByRole('cell')
        .slice(0, 3)
        .map((cell) => cell.querySelector('input')?.value ?? cell.textContent),
    ])
}

/** The totals under the lines: label and amount. */
function totalsOf(region: HTMLElement) {
  const foot = within(region).getByRole('table').querySelector('tfoot') as HTMLElement
  return within(foot)
    .getAllByRole('row')
    .map((row) => [within(row).getByRole('rowheader').textContent, within(row).getAllByRole('cell')[0]?.textContent])
}

describe('the invoice card on the visit page (#25, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    setLanguage('az')
    dismissToast()
  })

  it.each(languages)(
    'in %s: a service added from the search, a quantity changed, a line removed, then Issue invoice: Total and Balance due from minor units; axe finds no violation',
    async (language) => {
      const { asked } = stubInvoiceApi(null, meOf({ language }))
      setLanguage(language)
      const user = userEvent.setup()
      renderApp(`/visits/${visitId}`)
      const expected = words[language]

      let region = await card(expected.invoice)
      expect(within(region).getByText(expected.empty)).toBeInTheDocument()
      expect(within(region).queryByRole('button', { name: expected.issue })).toBeNull()

      // The search offers the price list by name in the person's language, each with its price.
      const search = within(region).getByRole('combobox', { name: expected.addService })
      await user.type(search, expected.search[0])
      const option = await screen.findByRole('option', { name: new RegExp(expected.names[0]) })
      // textContent as written: toHaveTextContent folds the non-breaking space into a plain one.
      expect(option.textContent).toContain(expected.prices[0])
      await user.click(option)
      await waitFor(() => expect(linesOf(region)).toHaveLength(1))
      expect(search).toHaveValue('')
      await user.type(search, expected.search[1])
      await user.click(await screen.findByRole('option', { name: new RegExp(expected.names[1]) }))
      await waitFor(() => expect(linesOf(region)).toHaveLength(2))

      expect(within(region).getByText(expected.draft)).toBeInTheDocument()
      expect(
        within(within(region).getByRole('table'))
          .getAllByRole('columnheader')
          .map((cell) => cell.textContent)
          .filter(Boolean),
      ).toEqual(expected.columns)
      expect(linesOf(region)).toEqual([
        [expected.names[0], '1', expected.cell('25.00'), expected.cell('25.00')],
        [expected.names[1], '1', expected.cell('18.50'), expected.cell('18.50')],
      ])
      expect(totalsOf(region)).toEqual([[expected.total, expected.money(expected.cell('43.50'))]])

      // Two of the vaccination, then the consultation removed.
      const quantity = within(region).getByRole('textbox', { name: `${expected.quantity}: ${expected.names[1]}` })
      await user.clear(quantity)
      await user.type(quantity, '2{Enter}')
      await waitFor(() => expect(totalsOf(region)).toEqual([[expected.total, expected.money(expected.cell('62.00'))]]))
      await user.click(within(region).getByRole('button', { name: `${expected.remove}: ${expected.names[0]}` }))
      await waitFor(() => expect(linesOf(region)).toHaveLength(1))
      expect(linesOf(region)).toEqual([[expected.names[1], '2', expected.cell('18.50'), expected.cell('37.00')]])
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await user.click(within(region).getByRole('button', { name: expected.issue }))

      region = await card(expected.numbered)
      expect(await screen.findByText(expected.issued)).toBeInTheDocument()
      expect(within(region).getByText(expected.unpaid)).toBeInTheDocument()
      expect(totalsOf(region)).toEqual([
        [expected.total, expected.money(expected.cell('37.00'))],
        [expected.paid, expected.money(expected.cell('0.00'))],
        [expected.balanceDue, expected.money(expected.cell('37.00'))],
      ])
      // Issued, the invoice is read only: no search, no quantity field, no remove, no Issue invoice; it is corrected (#63) and printed (#97).
      expect(within(region).queryByRole('combobox')).toBeNull()
      expect(within(region).queryByRole('textbox')).toBeNull()
      expect(within(region).getAllByRole('button')).toHaveLength(2)
      // Each change was made against the version the one before it answered.
      expect(asked.map((request) => [request.method, request.ifMatch])).toEqual([
        ['PUT', null],
        ['PUT', '"1"'],
        ['PUT', '"2"'],
        ['POST', '"3"'],
        ['POST', '"4"'],
      ])
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )

  it("creates the draft with the visit's patient and owner, and choosing a service already on it raises its quantity", async () => {
    const { asked } = stubInvoiceApi()
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    const region = await card('Hesab-faktura')
    const search = within(region).getByRole('combobox', { name: 'Xidmət və ya məhsul əlavə et' })

    for (let n = 0; n < 2; n++) {
      await user.type(search, 'müa')
      await user.click(await screen.findByRole('option', { name: /Müayinə/ }))
      await waitFor(() => expect(asked).toHaveLength(n + 1))
    }

    expect(asked[0]?.body).toMatchObject({
      visitId,
      patientId: visit.patient.id,
      clientId: visit.owner.id,
      line: { serviceId: services[0]?.id, quantity: 1 },
    })
    expect(asked[1]?.path).toMatch(/\/quantity$/)
    await waitFor(() => expect(linesOf(region)).toEqual([['Müayinə', '2', '25,00', '50,00']]))
  })

  it("#77: the search offers the products sold without a prescription beside the services, and one joins the visit's invoice", async () => {
    setLanguage('en')
    const { asked } = stubInvoiceApi(null, meOf({ language: 'en' }))
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    const region = await card('Invoice')
    const search = within(region).getByRole('combobox', { name: 'Add a service or product' })
    await user.click(search)
    await user.click(await screen.findByRole('option', { name: /Consultation/ }))
    await waitFor(() => expect(linesOf(region)).toHaveLength(1))
    await user.click(search)
    expect(screen.queryByRole('option', { name: /Antibiotic/ })).toBeNull()
    await user.click(screen.getByRole('option', { name: /Brush/ }))
    await waitFor(() => expect(linesOf(region)).toHaveLength(2))
    expect(asked.at(-1)?.body).toEqual({ productId: brush.id, quantity: 1 })
    expect(linesOf(region)[1]).toEqual(['Brush', '1', '9.00', '9.00'])
  })

  it('the search finds a service by any of its three names, shown by the name in the person’s language', async () => {
    stubInvoiceApi()
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    const region = await card('Hesab-faktura')
    const search = within(region).getByRole('combobox', { name: 'Xidmət və ya məhsul əlavə et' })

    for (const typed of ['вакц', 'vacc', 'peyv']) {
      await user.clear(search)
      await user.type(search, typed)
      const found = await screen.findAllByRole('option')
      expect(found, typed).toHaveLength(1)
      // The name in the person's language first, then the price and the other two names.
      expect(found[0], typed).toHaveTextContent(/^Peyvənd18,50 ₼ · Вакцинация · Vaccination$/)
    }
  })

  it.each([
    [
      'az',
      {
        open: 'Endirim',
        give: 'Endirim et',
        percent: 'Faiz',
        amount: 'Məbləğ',
        amountField: 'Məbləğ, ₼',
        reason: 'Endirimin səbəbi',
        target: 'Nəyə endirim',
        remove: 'Endirimi çıxar',
        subtotal: 'Aralıq cəm',
        noPercent: '0-dan böyük, 100-dən çox olmayan faiz daxil edin',
        noReason: 'Endirimin səbəbini daxil edin',
        max: `Ən çoxu 25,00${NBSP}₼ daxil edin`,
        stands: 'Bir sətrə endirim etmək üçün əvvəlcə bu endirimi çıxarın.',
      },
    ],
    [
      'ru',
      {
        open: 'Скидка',
        give: 'Сделать скидку',
        percent: 'Процент',
        amount: 'Сумма',
        amountField: 'Сумма, ₼',
        reason: 'Причина скидки',
        target: 'На что скидка',
        remove: 'Убрать скидку',
        subtotal: 'Подытог',
        noPercent: 'Введите процент больше 0 и не больше 100',
        noReason: 'Введите причину скидки',
        max: `Введите не больше 25,00${NBSP}₼`,
        stands: 'Чтобы сделать скидку на одну строку, сначала уберите эту.',
      },
    ],
    [
      'en',
      {
        open: 'Discount',
        give: 'Give discount',
        percent: 'Percentage',
        amount: 'Amount',
        amountField: 'Amount, AZN',
        reason: 'Reason for the discount',
        target: 'Discount on',
        remove: 'Remove discount',
        subtotal: 'Subtotal',
        noPercent: 'Enter a percentage above 0 and up to 100',
        noReason: 'Enter the reason for the discount',
        max: `Enter no more than AZN${NBSP}25.00`,
        stands: 'To discount one line, remove this discount first.',
      },
    ],
  ] as const)(
    'in %s: a discount on one line, then on the whole invoice, changed and taken away (#60); axe finds no violation',
    async (language, w) => {
      const { asked } = stubInvoiceApi(null, meOf({ language }))
      setLanguage(language)
      const user = userEvent.setup()
      renderApp(`/visits/${visitId}`)
      const expected = words[language]
      const region = await card(expected.invoice)
      const search = within(region).getByRole('combobox', { name: expected.addService })
      await user.type(search, expected.search[0])
      await user.click(await screen.findByRole('option', { name: new RegExp(expected.names[0]) }))
      await waitFor(() => expect(linesOf(region)).toHaveLength(1))
      const field = (dialog: HTMLElement, name: string) =>
        within(dialog).getByRole('textbox', { name: (label) => label.startsWith(name) })

      await user.click(within(region).getByRole('button', { name: w.open }))
      let dialog = await screen.findByRole('dialog', { name: w.open })
      await user.click(within(dialog).getByRole('button', { name: w.give }))
      expect(await within(dialog).findByText(w.noPercent)).toBeInTheDocument()
      expect(within(dialog).getByText(w.noReason)).toBeInTheDocument()
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      // An amount off the one line, no more than it comes to.
      await user.selectOptions(within(dialog).getByRole('combobox', { name: w.target }), expected.names[0])
      await user.click(within(dialog).getByRole('radio', { name: w.amount }))
      await user.type(field(dialog, w.amountField), '25,01')
      await user.type(field(dialog, w.reason), 'Aksiya')
      await user.click(within(dialog).getByRole('button', { name: w.give }))
      expect(await within(dialog).findByText(w.max.replace(NBSP, ' '))).toBeInTheDocument()
      await user.clear(field(dialog, w.amountField))
      await user.type(field(dialog, w.amountField), '5')
      await user.click(within(dialog).getByRole('button', { name: w.give }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(asked.at(-1)?.body).toEqual({ discount: { type: 'amount', amountMinor: 500, reason: 'Aksiya' } })
      expect(linesOf(region)).toEqual([
        [`${expected.names[0]}${w.open}: Aksiya`, '1', expected.cell('25.00'), expected.cell('20.00')],
      ])
      expect(totalsOf(region)).toEqual([[expected.total, expected.money(expected.cell('20.00'))]])

      // It opens on the line's; the whole invoice's takes its place.
      await user.click(within(region).getByRole('button', { name: w.open }))
      dialog = await screen.findByRole('dialog', { name: w.open })
      expect(field(dialog, w.amountField)).toHaveValue(expected.cell('5.00'))
      await user.selectOptions(within(dialog).getByRole('combobox', { name: w.target }), 'whole')
      await user.type(field(dialog, w.percent), '10')
      await user.type(field(dialog, w.reason), 'Daimi')
      await user.click(within(dialog).getByRole('button', { name: w.give }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(asked.at(-1)?.path).toMatch(/invoices\/[^/]+\/discount$/)
      expect(asked.at(-1)?.body).toEqual({ discount: { type: 'percent', percent: 10, reason: 'Daimi' } })
      expect(linesOf(region)).toEqual([[expected.names[0], '1', expected.cell('25.00'), expected.cell('25.00')]])
      const totals = totalsOf(region)
      expect(totals.map(([label]) => label)).toEqual([w.subtotal, `${w.open} 10%: Daimi`, expected.total])
      expect(totals[1]?.[1]).toContain(expected.cell('2.50'))
      expect(totals[2]?.[1]).toBe(expected.money(expected.cell('22.50')))

      await user.click(within(region).getByRole('button', { name: w.open }))
      dialog = await screen.findByRole('dialog', { name: w.open })
      expect(within(dialog).getByRole('combobox', { name: w.target })).toBeDisabled()
      expect(within(dialog).getByText(w.stands)).toBeInTheDocument()
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      await user.click(within(dialog).getByRole('button', { name: w.remove }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(asked.at(-1)?.body).toEqual({ discount: null })
      expect(totalsOf(region)).toEqual([[expected.total, expected.money(expected.cell('25.00'))]])
    },
  )

  it('an issued invoice shows its discount and offers none (#60)', async () => {
    const lineDiscount = { percent: null, amountMinor: 500, reason: 'Aksiya' }
    stubInvoiceApi({
      id: '019a3f00-0000-7000-8000-0000000001a1',
      status: 'issued',
      version: 4,
      number: '41',
      issuedAt: '2026-10-27T05:40:00.000Z',
      visitId,
      patientId: visit.patient.id,
      clientId: visit.owner.id,
      currency: 'AZN',
      lines: [
        {
          id: '019a3f00-0000-7000-8000-0000000001b1',
          kind: 'service',
          serviceId: services[0]?.id as string,
          description: services[0]?.names as Invoice['lines'][number]['description'],
          quantity: 1,
          unit: null,
          batches: [],
          available: null,
          productId: null,
          actId: null,
          unitPriceMinor: 2500,
          grossMinor: 2500,
          discount: lineDiscount,
          totalMinor: 2000,
        },
      ],
      subtotalMinor: 2500,
      discount: null,
      totalMinor: 2000,
      paidMinor: 0,
      remainderMinor: 2000,
      replaces: null,
    })
    renderApp(`/visits/${visitId}`)
    const region = await card('Hesab-faktura № 41')
    expect(within(region).getByText('Endirim: Aksiya')).toBeInTheDocument()
    expect(within(region).queryByRole('button', { name: 'Endirim' })).toBeNull()
  })

  const correction = {
    az: {
      open: 'Hesab-fakturanı düzəlt',
      explain: /^Hesab-faktura № 41 ləğv ediləcək/,
      paid: /^Ödənilmiş 10,00 ₼ yeni/,
      reason: 'Düzəlişin səbəbi',
      needed: 'Səbəbi daxil edin',
      opened: 'Düzəliş üçün qaralama açıldı',
      replaces: 'Hesab-faktura № 41 əvəzinə: Səhv xidmət',
      voided: 'Ləğv edilib · Səhv xidmət',
    },
    ru: {
      open: 'Исправить счёт',
      explain: /^Счёт № 41 будет аннулирован/,
      paid: /^Оплаченные 10,00 ₼ пойдут/,
      reason: 'Причина исправления',
      needed: 'Введите причину',
      opened: 'Черновик для исправления открыт',
      replaces: 'Вместо счёта № 41: Səhv xidmət',
      voided: 'Аннулирован · Səhv xidmət',
    },
    en: {
      open: 'Correct invoice',
      explain: /^Invoice No. 41 will be void/,
      paid: /^The AZN 10.00 paid goes/,
      reason: 'Reason for the correction',
      needed: 'Enter the reason',
      opened: 'Draft opened for the correction',
      replaces: 'In place of invoice No. 41: Səhv xidmət',
      voided: 'Void · Səhv xidmət',
    },
  } as const

  it.each(languages)(
    'in %s: Correct invoice says what it does and asks why; the draft takes the card, and the void one opens as it was issued; axe finds no violation (#63)',
    async (language) => {
      const line = lineOf('019a3f00-0000-7000-8000-0000000001b1', services[0]?.id as string, 1)
      const { server, asked } = stubInvoiceApi(
        {
          id: '019a3f00-0000-7000-8000-0000000001a1',
          status: 'issued',
          version: 5,
          number: '41',
          issuedAt: '2026-10-27T05:40:00.000Z',
          visitId,
          patientId: visit.patient.id,
          clientId: visit.owner.id,
          currency: 'AZN',
          lines: [line],
          subtotalMinor: 2500,
          discount: null,
          totalMinor: 2500,
          paidMinor: 1000,
          remainderMinor: 1500,
          replaces: null,
        },
        meOf({ language }),
      )
      setLanguage(language)
      const user = userEvent.setup()
      renderApp(`/visits/${visitId}`)
      const expected = words[language]
      const w = correction[language]

      const region = await card(expected.numbered)
      await user.click(within(region).getByRole('button', { name: w.open }))
      const dialog = within(await screen.findByRole('dialog', { name: w.open }))
      expect(dialog.getByText(w.explain)).toBeInTheDocument()
      expect(dialog.getByText(w.paid)).toBeInTheDocument()
      await user.click(dialog.getByRole('button', { name: w.open }))
      expect(await dialog.findByText(w.needed)).toBeInTheDocument()
      await user.type(dialog.getByRole('textbox', { name: w.reason }), 'Səhv xidmət')
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      await user.click(dialog.getByRole('button', { name: w.open }))

      const draft = await card(expected.invoice)
      expect(await screen.findByText(w.opened)).toBeInTheDocument()
      expect(asked.at(-1)).toMatchObject({ method: 'POST', ifMatch: '"5"', body: { reason: 'Səhv xidmət' } })
      expect(within(draft).getByText(expected.draft)).toBeInTheDocument()
      expect(within(draft).getByRole('button', { name: expected.issue })).toBeInTheDocument()
      expect(asked.at(-1)?.body).toMatchObject({ id: server.invoice?.id })

      await user.click(within(draft).getByRole('button', { name: w.replaces }))
      const voided = await screen.findByRole('dialog', { name: expected.numbered })
      expect(within(voided).getByText(w.voided)).toBeInTheDocument()
      await within(voided).findByRole('table')
      expect(linesOf(voided)).toEqual([[expected.names[0], '1', expected.cell('25.00'), expected.cell('25.00')]])
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )

  it('a change a colleague beat says so, and Refresh shows the invoice as it now stands', async () => {
    const { server } = stubInvoiceApi({
      id: '019a3f00-0000-7000-8000-0000000001a1',
      status: 'draft',
      version: 3,
      number: null,
      issuedAt: null,
      visitId,
      patientId: visit.patient.id,
      clientId: visit.owner.id,
      currency: 'AZN',
      lines: [
        {
          id: '019a3f00-0000-7000-8000-0000000001b1',
          kind: 'service',
          serviceId: services[0]?.id as string,
          description: services[0]?.names as Invoice['lines'][number]['description'],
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
      paidMinor: 0,
      remainderMinor: 2500,
      replaces: null,
    })
    server.stale = true
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    const region = await card('Hesab-faktura')

    await user.click(within(region).getByRole('button', { name: 'Çıxar: Müayinə' }))

    expect(await within(region).findByText('Siz redaktə edərkən başqa əməkdaş dəyişiklik edib')).toBeInTheDocument()
    expect(linesOf(region)).toHaveLength(1)
    server.stale = false
    await user.click(within(region).getByRole('button', { name: 'Yenilə' }))
    await waitFor(() =>
      expect(within(region).queryByText('Siz redaktə edərkən başqa əməkdaş dəyişiklik edib')).toBeNull(),
    )
  })

  it('Cancel visit with an issued invoice is refused, and the page says so and stays', async () => {
    const { server } = stubInvoiceApi()
    server.cancel = () => problemAnswer(409, "The visit's invoice is issued")
    const user = userEvent.setup()
    const { router } = renderApp(`/visits/${visitId}`)
    await card('Hesab-faktura')

    await user.click(await screen.findByRole('button', { name: words.az.cancel }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: words.az.cancel }))

    expect(await screen.findByText(words.az.cancelRefused)).toBeInTheDocument()
    expect(router.state.location.pathname).toBe(`/visits/${visitId}`)
  })
})
