import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Invoice, InvoicePayments, NewPayment, NewRefund, SaleProducts, Sales, StaffRole } from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { dismissToast, formatDate } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { uuidv7 } from '../ids'
import { axeOptions, meOf, problemAnswer, renderApp, stubApi, violationsOf } from '../test-support'
import { practiceToday } from '../time'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const me = meOf()
const practicePath = `/api/p/${me.practice.id}`
const invoicesPath = `${practicePath}/invoices/`
const today = practiceToday(me.practice.timeZone)
const staffOf = (role: StaffRole = 'receptionist', language: Language = 'en') =>
  meOf({ language, practice: { ...me.practice, roles: [role] } })
const aysel = { id: '019a3f00-0000-7000-8000-0000000000d1', displayName: 'Aysel Quliyeva' }
const tural = {
  id: '019a3f00-0000-7000-8000-00000000c1e1',
  firstName: 'Tural',
  lastName: 'Quliyev',
  patronymic: null,
}

type Product = SaleProducts['products'][number]
const productOf = (id: number, en: string, az: string, ru: string, more: Partial<Product> = {}): Product => ({
  id: `019a3f00-0000-7000-8000-00000000bb0${id}`,
  names: { az, ru, en },
  strength: null,
  unit: 'piece',
  priceMinor: 2400,
  currency: 'AZN',
  onHand: 5,
  needsPrescription: false,
  ...more,
})
const food = productOf(1, 'Dog food', 'İt yemi', 'Корм для собак')
const collar = productOf(2, 'Flea collar', 'Birə boyunluğu', 'Ошейник от блох', { priceMinor: 1200, onHand: 1 })
const antibiotic = productOf(3, 'Amoxicillin', 'Amoksisillin', 'Амоксициллин', { needsPrescription: true })
const products = [food, collar, antibiotic]

const lineOf = (id: string, product: Product, quantity: number, more: Partial<Invoice['lines'][number]> = {}) => ({
  id,
  kind: 'sale' as const,
  serviceId: null,
  productId: product.id,
  description: product.names,
  quantity,
  unit: product.unit,
  batches: [],
  available: product.onHand,
  actId: null,
  unitPriceMinor: product.priceMinor,
  grossMinor: quantity * product.priceMinor,
  discount: null,
  totalMinor: quantity * product.priceMinor,
  ...more,
})

/** An invoice with no visit, its totals added up from its lines. */
const saleOf = (more: Partial<Invoice> = {}): Invoice => {
  const lines = more.lines ?? [lineOf(uuidv7(), food, 2)]
  const totalMinor = lines.reduce((sum, line) => sum + line.totalMinor, 0)
  const { paidMinor = 0 } = more
  return {
    id: uuidv7(),
    status: 'draft',
    version: 1,
    number: null,
    issuedAt: null,
    visitId: null,
    patientId: null,
    clientId: null,
    currency: 'AZN',
    discount: null,
    replaces: null,
    ...more,
    lines,
    subtotalMinor: totalMinor,
    totalMinor,
    paidMinor,
    remainderMinor: totalMinor - paidMinor,
  }
}

type Server = {
  sales: Map<string, Invoice>
  payments: InvoicePayments['payments']
  /** Answers the next change of an invoice instead. */
  refuse?: () => Response
}

/** A fake of the counter's routes: each change answers the invoice as it then stands, as the API's do. */
function stubSales({ sales = [], who = staffOf() }: { sales?: Invoice[]; who?: ReturnType<typeof meOf> } = {}) {
  const server: Server = { sales: new Map(sales.map((sale) => [sale.id, sale])), payments: [] }
  const answer = (stored: Invoice, more: Partial<Invoice>) => {
    const next = saleOf({ ...stored, ...more, version: stored.version + 1 })
    server.sales.set(next.id, next)
    return Response.json(next)
  }
  const invoices = (method: string) => (body: unknown) => {
    const [id = '', verb, itemId = '', action] = asked.at(-1)?.path.slice(invoicesPath.length).split('/') ?? []
    const stored = server.sales.get(id)
    if (method === 'GET') {
      if (verb === 'payments') return Response.json({ payments: server.payments })
      return stored ? Response.json(stored) : problemAnswer(404, 'No such invoice')
    }
    const refused = server.refuse?.()
    server.refuse = undefined
    if (refused) return refused
    const sent = body as { line: { id: string }; productId: string; quantity: number; clientId: string | null }
    const added = (lineId: string, { productId, quantity }: { productId: string; quantity: number }) =>
      lineOf(lineId, products.find((item) => item.id === productId) as Product, quantity)
    if (!stored) {
      const line = sent.line as { id: string; productId: string; quantity: number }
      const sale = saleOf({ id, clientId: sent.clientId, lines: [added(line.id, line)] })
      server.sales.set(id, sale)
      return Response.json(sale)
    }
    if (verb === 'client') return answer(stored, { clientId: sent.clientId })
    if (verb === 'discard') {
      server.sales.set(id, { ...stored, status: 'discarded' })
      return new Response(null, { status: 204 })
    }
    if (verb === 'lines') {
      const line = stored.lines.find((item) => item.id === itemId)
      if (action === 'remove') return answer(stored, { lines: stored.lines.filter((item) => item !== line) })
      if (action === 'quantity' && line) {
        const product = products.find((item) => item.id === line.productId) as Product
        const changed = lineOf(line.id, product, sent.quantity)
        return answer(stored, { lines: stored.lines.map((item) => (item === line ? changed : item)) })
      }
      return answer(stored, { lines: [...stored.lines, added(itemId, sent)] })
    }
    if (verb === 'correct') {
      const { id: newId, reason } = body as { id: string; reason: string }
      server.sales.set(id, { ...stored, status: 'void' })
      return answer(stored, {
        id: newId,
        status: 'draft',
        number: null,
        replaces: { id, number: stored.number ?? '', reason },
        lines: stored.lines.map((line) => ({ ...line, batches: [] })),
      })
    }
    const issued = { status: 'issued', number: '77', issuedAt: `${today}T05:40:00.000Z` } as const
    if (verb === 'refunds') return answer(stored, { paidMinor: stored.paidMinor - (body as NewRefund).amountMinor })
    if (verb === 'payments') {
      const paid = body as NewPayment
      server.payments = [
        {
          id: itemId,
          occurredAt: issued.issuedAt,
          method: paid.method,
          amountMinor: paid.amountMinor,
          receivedBy: aysel,
          fiscalReceipt: null,
        },
      ]
      return answer(stored, { ...issued, paidMinor: stored.paidMinor + paid.amountMinor })
    }
    return answer(stored, issued)
  }
  const asked = stubApi(fetchMock, {
    'GET /api/me': () => Response.json(who),
    [`GET ${practicePath}/visits`]: () => Response.json({ day: today, visits: [] }),
    [`GET ${practicePath}/sales`]: () => Response.json({ day: today, sales: [] } satisfies Sales),
    [`GET ${practicePath}/sales/products`]: () => Response.json({ products }),
    [`POST ${practicePath}/clients/search`]: () =>
      Response.json({ clients: [{ ...tural, phone: '050 123 45 67', balance: null }], more: false }),
    [`GET ${practicePath}/clients/${tural.id}/account`]: () =>
      Response.json({
        client: { ...tural, phone: '050 123 45 67' },
        balanceMinor: 0,
        debt: { unpaid: [], prepaymentMinor: 0, held: [], currency: 'AZN' },
        entries: [],
      }),
    [`GET ${practicePath}/clients/${tural.id}/debt`]: () =>
      Response.json({ unpaid: [], prepaymentMinor: 0, held: [], currency: 'AZN' }),
    [`GET ${invoicesPath}*`]: invoices('GET'),
    [`PUT ${invoicesPath}*`]: invoices('PUT'),
    [`POST ${invoicesPath}*`]: invoices('POST'),
  })
  return { server, asked }
}

const words = {
  az: {
    pharmacy: 'Aptek',
    newSale: 'Yeni satış',
    add: 'Məhsul əlavə et',
    search: 'yem',
    needs: /Amoksisillin.*Reseptlə buraxılır/,
    take: 'Ödəniş qəbul et',
    due: 'Borc: 60,00 ₼',
    received: 'Alınan nağd pul, ₼',
    change: 'Qaytarılan məbləğ: 40,00 ₼',
    record: 'Ödənişi qeydə al',
    number: 'Hesab-faktura № 77',
    payments: 'Ödənişlər',
    nobody: 'Qeydiyyatsız alıcı',
  },
  ru: {
    pharmacy: 'Аптека',
    newSale: 'Новая продажа',
    add: 'Добавить товар',
    search: 'корм',
    needs: /Амоксициллин.*Отпускается по рецепту/,
    take: 'Принять оплату',
    due: 'Долг: 60,00 ₼',
    received: 'Получено наличными, ₼',
    change: 'Сдача: 40,00 ₼',
    record: 'Провести оплату',
    number: 'Счёт № 77',
    payments: 'Оплаты',
    nobody: 'Без регистрации',
  },
  en: {
    pharmacy: 'Pharmacy',
    newSale: 'New sale',
    add: 'Add a product',
    search: 'food',
    needs: /Amoxicillin.*Needs a prescription/,
    take: 'Take payment',
    due: 'Balance due: AZN 60.00',
    received: 'Cash received, AZN',
    change: 'Change: AZN 40.00',
    record: 'Record payment',
    number: 'Invoice No. 77',
    payments: 'Payments',
    nobody: 'Not registered',
  },
} as const satisfies Record<Language, unknown>

const read = (element: HTMLElement) => (element.textContent ?? '').replaceAll('\u00a0', ' ')
const changesOf = (asked: ReturnType<typeof stubApi>) =>
  asked.filter(({ method, path }) => method !== 'GET' && path.startsWith(invoicesPath))

describe('A sale over the counter (#76, #77, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    dismissToast()
  })

  it.each(languages)(
    'in %s: from Pharmacy, New sale finds products by name, takes the whole amount in cash with its change, and shows the issued sale with its payment; axe finds no violation',
    async (language) => {
      const { asked } = stubSales({ who: staffOf('receptionist', language) })
      setLanguage(language)
      const w = words[language]
      const user = userEvent.setup()
      const { router } = renderApp('/sales')
      await screen.findByRole('heading', { level: 1, name: w.pharmacy })
      await user.click(screen.getByRole('button', { name: w.newSale }))
      await screen.findByRole('heading', { level: 1, name: w.newSale })
      const search = await screen.findByRole('combobox', { name: w.add })
      await user.click(search)
      const refused = await screen.findByRole('option', { name: w.needs })
      expect(refused).toHaveAttribute('aria-disabled', 'true')
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      await user.type(search, w.search)
      await user.click(screen.getByRole('option'))
      for (const product of [food, collar]) {
        await waitFor(() => expect(search).toHaveValue(''))
        await user.click(search)
        await user.click(screen.getByRole('option', { name: new RegExp(product.names[language] ?? '') }))
      }
      const id = router.state.location.pathname.split('/').at(-1)
      const sent = { id: expect.any(String), productId: food.id, quantity: 1 }
      await waitFor(() => expect(changesOf(asked)).toHaveLength(3))
      expect(changesOf(asked).map(({ body }) => body)).toEqual([
        { visitId: null, clientId: null, line: sent },
        { quantity: 2 },
        { productId: collar.id, quantity: 1 },
      ])

      await user.click(await screen.findByRole('button', { name: w.take }))
      const dialog = within(await screen.findByRole('dialog'))
      expect(read(dialog.getByRole('heading', { level: 2 }).closest('[role=dialog]') as HTMLElement)).toContain(w.due)
      await user.type(dialog.getByRole('textbox', { name: w.received }), '100')
      expect(
        dialog.getByText((_, element) => element?.children.length === 0 && read(element as HTMLElement) === w.change),
      ).toBeInTheDocument()
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      await user.click(dialog.getByRole('button', { name: w.record }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(changesOf(asked).at(-1)).toMatchObject({
        path: expect.stringContaining(`${id}/payments/`),
        body: { amountMinor: 6000, owedMinor: 6000, receivedMinor: 10000, method: 'cash' },
      })
      await screen.findByRole('region', { name: w.number })
      expect(screen.getByText(w.nobody)).toBeInTheDocument()
      expect(await screen.findByRole('table', { name: w.payments })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: w.take })).toBeNull()
      expect(screen.getByRole('button', { name: w.newSale })).toBeInTheDocument()
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )

  it('#76: more than there is is said on the draft, and refused in the dialog when somebody else sold it meanwhile', async () => {
    const sale = saleOf({ lines: [lineOf(uuidv7(), collar, 3)] })
    const { server } = stubSales({ sales: [sale] })
    setLanguage('en')
    const user = userEvent.setup()
    renderApp(`/sales/${sale.id}`)
    await screen.findByText('Not enough in stock')
    expect(screen.getByText(/^Flea collar\./)).toHaveTextContent('Flea collar. On hand: 1 pcs')
    // Nobody named owes nothing, so there is nothing to issue without a payment.
    expect(screen.queryByRole('button', { name: 'Issue invoice' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Take payment' }))
    server.refuse = () =>
      Response.json(
        { title: 'Short', status: 409, errors: [{ path: ['lines', 'x'], code: 'more_than_on_hand' }] },
        { status: 409 },
      )
    await user.click(await screen.findByRole('button', { name: 'Record payment' }))
    expect(await screen.findByText('There is not enough in stock')).toBeInTheDocument()
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  })

  it('#76: a client found by name is on the sale from its first product, can owe it, and be taken off again', async () => {
    const { asked, server } = stubSales()
    setLanguage('en')
    const user = userEvent.setup()
    renderApp(`/sales/${uuidv7()}`)
    const client = await screen.findByRole('combobox', { name: 'Name or phone' })
    await user.type(client, 'Quliyev')
    await user.click(await screen.findByRole('option', { name: /Quliyev Tural/ }))
    const search = screen.getByRole('combobox', { name: 'Add a product' })
    await user.click(search)
    await user.click(await screen.findByRole('option', { name: /Dog food/ }))
    await screen.findByRole('button', { name: 'Issue invoice' })
    expect(changesOf(asked)[0]?.body).toMatchObject({ clientId: tural.id })
    expect(client).toHaveValue('Quliyev Tural')

    await user.click(within(client.closest('.vt-input') as HTMLElement).getByRole('button', { name: 'Clear' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Issue invoice' })).toBeNull())
    expect(changesOf(asked).at(-1)).toMatchObject({ body: { clientId: null } })

    await user.type(client, 'Quliyev')
    await user.click(await screen.findByRole('option', { name: /Quliyev Tural/ }))
    await user.click(await screen.findByRole('button', { name: 'Issue invoice' }))
    await screen.findByRole('region', { name: 'Invoice No. 77' })
    expect(screen.getByRole('link', { name: 'Quliyev Tural' })).toHaveAttribute('href', `/clients/${tural.id}`)
    expect(screen.getByRole('button', { name: 'Take payment' })).toBeInTheDocument()
    expect([...server.sales.values()]).toMatchObject([{ status: 'issued', clientId: tural.id }])
  })

  it('#77: part of a paid sale comes back: corrected, the line lowered, the difference refunded for the same reason, and issued again', async () => {
    const paid = saleOf({ status: 'issued', number: '41', paidMinor: 4800, lines: [lineOf(uuidv7(), food, 2)] })
    const { asked } = stubSales({ sales: [paid] })
    setLanguage('en')
    const user = userEvent.setup()
    const { router } = renderApp(`/sales/${paid.id}`)
    await user.click(await screen.findByRole('button', { name: 'Correct invoice' }))
    const correction = within(await screen.findByRole('dialog'))
    expect(correction.getByText(/^Products sold go back to stock/)).toBeInTheDocument()
    await user.type(correction.getByRole('textbox', { name: 'Reason for the correction' }), 'One bag back')
    await user.click(correction.getByRole('button', { name: 'Correct invoice' }))
    await screen.findByText(/In place of invoice No\. 41/)
    expect(router.state.location.pathname).not.toBe(`/sales/${paid.id}`)

    const quantity = screen.getByRole('textbox', { name: 'Quantity: Dog food' })
    await user.clear(quantity)
    await user.type(quantity, '1{Enter}')
    expect(read(await screen.findByText(/^To refund:/))).toBe('To refund: AZN 24.00')
    expect(screen.queryByRole('button', { name: 'Issue invoice' })).toBeNull()
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Refund' }))
    const refund = within(await screen.findByRole('dialog'))
    expect(refund.getByRole('textbox', { name: 'Amount, AZN' })).toHaveValue('24.00')
    expect(refund.getByRole('textbox', { name: 'Reason for the refund' })).toHaveValue('One bag back')
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    await user.click(refund.getByRole('button', { name: 'Refund payment' }))
    await user.click(await screen.findByRole('button', { name: 'Issue invoice' }))
    await screen.findByRole('region', { name: 'Invoice No. 77' })
    expect(changesOf(asked).map(({ body }) => body)).toEqual([
      { id: expect.any(String), reason: 'One bag back' },
      { quantity: 1 },
      { amountMinor: 2400, method: 'cash', reason: 'One bag back' },
      undefined,
    ])
  })

  it('#77: a sale is cancelled only once what nobody named paid is refunded; whoever may not refund is told so', async () => {
    // All that was paid, not only what is above the total of what is still on it.
    const held = saleOf({
      paidMinor: 4800,
      lines: [lineOf(uuidv7(), collar, 1)],
      replaces: { id: uuidv7(), number: '41', reason: 'Returned' },
    })
    const { server } = stubSales({ sales: [held] })
    setLanguage('en')
    const user = userEvent.setup()
    const { router } = renderApp(`/sales/${held.id}`)
    await user.click(await screen.findByRole('button', { name: 'Cancel sale' }))
    const asking = within(await screen.findByRole('dialog', { name: 'Cancel the sale?' }))
    expect(asking.queryByRole('button', { name: 'Cancel sale' })).toBeNull()
    await user.click(asking.getByRole('button', { name: 'Refund' }))
    expect(await screen.findByRole('textbox', { name: 'Amount, AZN' })).toHaveValue('48.00')
    await user.click(screen.getByRole('button', { name: 'Refund payment' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await user.click(screen.getByRole('button', { name: 'Cancel sale' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel sale' }))
    await screen.findByRole('heading', { level: 1, name: 'Pharmacy' })
    expect(router.state.location.pathname).toBe('/sales')
    expect(server.sales.get(held.id)?.status).toBe('discarded')
  })

  it('#77: a sale a colleague cancelled is shown as cancelled, whether found so or changed after', async () => {
    const sale = saleOf()
    const { server } = stubSales({ sales: [sale] })
    setLanguage('en')
    const user = userEvent.setup()
    renderApp(`/sales/${sale.id}`)
    await user.click(await screen.findByRole('button', { name: /^Remove.*Dog food/ }))
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull())
    server.sales.set(sale.id, { ...sale, status: 'discarded' })
    server.refuse = () => problemAnswer(404, 'No such invoice')
    await user.click(screen.getByRole('combobox', { name: 'Add a product' }))
    await user.click(await screen.findByRole('option', { name: /Dog food/ }))
    await user.click(await screen.findByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText('Cancelled')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Add a product' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Take payment' })).toBeNull()
    expect(screen.getByRole('button', { name: 'New sale' })).toBeInTheDocument()
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  })

  it('#77: an assistant sees what is to be refunded, and gives no money back', async () => {
    const held = saleOf({ paidMinor: 7200, replaces: { id: uuidv7(), number: '41', reason: 'Returned' } })
    stubSales({ sales: [held], who: staffOf('assistant') })
    setLanguage('en')
    renderApp(`/sales/${held.id}`)
    expect(read(await screen.findByText(/^To refund:/))).toBe('To refund: AZN 24.00')
    expect(screen.queryByRole('button', { name: 'Refund' })).toBeNull()
  })

  it("#77: Pharmacy lists the day's sales and the unfinished ones, each opening its page", async () => {
    const { asked } = stubSales()
    const day = '2026-10-26T05:40:00.000Z'
    const row = {
      by: aysel,
      client: null,
      items: [food.names, collar.names],
      currency: 'AZN' as const,
      totalMinor: 3600,
    }
    const draft = saleOf()
    const sales: Sales['sales'] = [
      { ...row, id: draft.id, status: 'draft', number: null, at: day, remainderMinor: 3600 },
      {
        ...row,
        id: uuidv7(),
        status: 'issued',
        number: '42',
        at: `${today}T05:40:00.000Z`,
        client: tural,
        remainderMinor: 600,
      },
    ]
    const answered = fetchMock.getMockImplementation() as typeof fetch
    fetchMock.mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname === `${practicePath}/sales`) return Response.json({ day: today, sales })
      return answered(input, init)
    })
    setLanguage('en')
    const user = userEvent.setup()
    const { router } = renderApp('/sales')
    const rows = within(await screen.findByRole('table', { name: 'Pharmacy' })).getAllByRole('row')
    const cells = rows.slice(1).map((item) => within(item).getAllByRole('cell').map(read))
    const started = `${formatDate('2026-10-26').replaceAll('\u00a0', ' ')}, 09:40`
    const goods = 'Dog food, Flea collar'
    expect(cells).toEqual([
      [started, '', goods, 'Not registered', 'Aysel Quliyeva', 'Draft', '36.00'],
      ['09:40', '42', goods, 'Quliyev Tural', 'Aysel Quliyeva', 'Partly paid', '36.00'],
    ])
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    await user.click(rows[1] as HTMLElement)
    await waitFor(() => expect(router.state.location.pathname).toBe(`/sales/${draft.id}`))
    expect(asked.length).toBeGreaterThan(0)
  })
})
