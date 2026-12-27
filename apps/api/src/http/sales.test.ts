import type { Invoice, InvoicePayments, NewInvoice, ProductStock, SaleProducts, Sales, Till } from '@vetora/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadProducts } from '../modules/inventory/index.js'
import { migrate } from '../platform/db/migrator.js'
import {
  connectTestClient,
  databaseTestsEnabled,
  escapeIdentifier as ident,
  resetTestDatabase,
  type TestClient,
  type TestDatabaseUrls,
  testDatabaseUrls,
} from '../platform/db/test-support.js'
import { uuidv7 } from '../platform/ids.js'
import { type ApiPractice, type Login, provisionApiPractice, receiveLot, startVisit } from '../test-support.js'

/** Sales over the counter through the API (spec #75; BL-1, RX-1, ADR 0014): #76 selling, #77 returns, the day's list and a visit's products; seam 2. */
describe.skipIf(!databaseTestsEnabled())('counter sales (#76, #77, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  let desk: Login
  let vet: Login
  let dog: string
  const products = {} as Record<string, string>
  const schema = () => ident(practice.schema)

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'sales.test')
    await migrator.query("select set_config('app.migration', 'sales.test', false)")
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    desk = await practice.addStaff('desk', ['receptionist'])
    vet = await practice.addStaff('vet', ['veterinarian'])
    const named = (en: string, priceMinor: number, requiresPrescription = false) => ({
      names: { en },
      kind: 'retail' as const,
      stockUnit: 'piece' as const,
      isControlled: false,
      requiresPrescription,
      priceMinor,
      currency: 'AZN' as const,
      doses: [],
    })
    await loadProducts({
      migratorUrl: urls.migrator,
      practiceCode: practice.slug,
      products: [
        named('Dog food', 2400),
        named('Flea collar', 1200),
        named('Lead', 900),
        named('Shampoo', 700),
        named('Toy', 500),
        named('Bowl', 300),
        named('Brush', 400),
        named('Antibiotic', 300, true),
      ],
    })
    const { rows } = await migrator.query<{ id: string; name_en: string }>(
      `select id, name_en from ${schema()}.product`,
    )
    for (const { id, name_en } of rows) products[name_en] = id
    const { species } = (await (await practice.request(vet, '/species')).json()) as {
      species: { id: string; code: string }[]
    }
    dog = species.find(({ code }) => code === 'dog')?.id as string
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  type Basket = Record<string, number>
  const ifMatch = ({ version }: Pick<Invoice, 'version'>) => ({ 'if-match': `"${version}"` })
  const answered = async <T>(response: Response): Promise<T> => {
    expect(response.status).toBe(200)
    return (await response.json()) as T
  }
  /** A refusal's status, and what it names. */
  const refused = async (response: Response) => {
    const { errors = [], code } = (await response.json()) as { errors?: { code: string }[]; code?: string }
    return [response.status, ...errors.map((item) => item.code), ...(code ? [code] : [])]
  }
  const start = (body: NewInvoice, id = uuidv7()) => practice.request(desk, `/invoices/${id}`, { method: 'PUT', body })
  const lineOf = (product: string, quantity: number) => ({ productId: products[product] as string, quantity })
  const addLine = (sale: Invoice, product: string, quantity: number) =>
    practice.request(desk, `/invoices/${sale.id}/lines/${uuidv7()}`, {
      method: 'PUT',
      headers: ifMatch(sale),
      body: lineOf(product, quantity),
    })
  /** A sale's draft with these products on it. */
  async function draft(basket: Basket, clientId: string | null = null): Promise<Invoice> {
    const [[first, quantity] = ['', 0], ...rest] = Object.entries(basket)
    let sale = await answered<Invoice>(
      await start({ visitId: null, clientId, line: { id: uuidv7(), ...lineOf(first, quantity) } }),
    )
    for (const [product, count] of rest) sale = await answered<Invoice>(await addLine(sale, product, count))
    return sale
  }
  const issue = (sale: Invoice) =>
    practice.request(desk, `/invoices/${sale.id}/issue`, { method: 'POST', headers: ifMatch(sale) })
  const pay = (sale: Invoice, amountMinor: number, { id = uuidv7(), owedMinor = amountMinor } = {}) =>
    practice.request(desk, `/invoices/${sale.id}/payments/${id}`, {
      method: 'PUT',
      headers: ifMatch(sale),
      body: { amountMinor, owedMinor, method: 'cash', receivedMinor: null, fiscalReceiptNumber: null },
    })
  /** A sale to nobody named, issued and paid. */
  const sold = async (basket: Basket) => {
    const sale = await draft(basket)
    return answered<Invoice>(await pay(sale, sale.totalMinor))
  }
  const correct = async (sale: Invoice, id = uuidv7()) =>
    answered<Invoice>(
      await practice.request(desk, `/invoices/${sale.id}/correct`, {
        method: 'POST',
        headers: ifMatch(sale),
        body: { id, reason: 'Brought back' },
      }),
    )
  const removeLine = async (sale: Invoice, index = 0) =>
    answered<Invoice>(
      await practice.request(desk, `/invoices/${sale.id}/lines/${sale.lines[index]?.id}/remove`, {
        method: 'POST',
        headers: ifMatch(sale),
      }),
    )
  const giveBack = (sale: Invoice, amountMinor: number, { id = uuidv7(), login = desk } = {}) =>
    practice.request(login, `/invoices/${sale.id}/refunds/${id}`, {
      method: 'PUT',
      body: { amountMinor, method: 'cash', reason: 'Brought back' },
    })
  const discard = (sale: Invoice) =>
    practice.request(desk, `/invoices/${sale.id}/discard`, { method: 'POST', headers: ifMatch(sale) })
  const received = (product: string, quantity: number, expiresIn = 30) =>
    receiveLot(urls, practice, { product, quantity, expiresIn })
  const stockOf = async (product: string) =>
    answered<ProductStock>(await practice.request(desk, `/stock/products/${products[product]}`))
  const onHand = async (product: string) => (await stockOf(product)).onHand.usable
  const batchesOf = async (product: string) =>
    Object.fromEntries((await stockOf(product)).batches.map(({ number, onHand: left }) => [number, left]))
  const salesToday = async () => (await answered<Sales>(await practice.request(desk, '/sales'))).sales
  const balanceOf = async (clientId: string) => {
    const account = await answered<{ balanceMinor: number; debt: { prepaymentMinor: number } }>(
      await practice.request(desk, `/clients/${clientId}/account`),
    )
    return [account.balanceMinor, account.debt.prepaymentMinor]
  }
  const registered = async () => (await startVisit(practice, vet, dog)).clientId

  it('#76, BL-1: products are sold to nobody named: issued and paid in one request, the stock taken from the first to expire, over two batches', async () => {
    const later = await received('Dog food', 5, 60)
    const sooner = await received('Dog food', 2, 10)
    await received('Flea collar', 4)
    const sale = await draft({ 'Dog food': 3, 'Flea collar': 1 })
    expect(sale).toMatchObject({ visitId: null, clientId: null, status: 'draft', totalMinor: 8400 })
    expect(sale.lines[0]).toMatchObject({ kind: 'sale', productId: products['Dog food'], unit: 'piece', batches: [] })
    expect(await onHand('Dog food')).toBe(7)

    const id = uuidv7()
    const paid = await answered<Invoice>(await pay(sale, 8400, { id }))
    expect(paid).toMatchObject({ status: 'issued', paidMinor: 8400, remainderMinor: 0 })
    expect(paid.lines[0]?.batches).toEqual([
      { number: sooner.number, expiryOn: sooner.expiryOn },
      { number: later.number, expiryOn: later.expiryOn },
    ])
    expect(await batchesOf('Dog food')).toEqual({ [later.number]: 4 })
    // The same payment again takes nothing more.
    expect((await answered<Invoice>(await pay(sale, 8400, { id }))).number).toBe(paid.number)
    expect(await onHand('Dog food')).toBe(4)

    const till = await answered<Till>(await practice.request(desk, '/till'))
    expect(till.payments.find((payment) => payment.id === id)).toMatchObject({ client: null, amountMinor: 8400 })
    const { payments } = await answered<InvoicePayments>(await practice.request(desk, `/invoices/${sale.id}/payments`))
    expect(payments).toMatchObject([{ id, amountMinor: 8400, method: 'cash', receivedBy: { id: desk.userId } }])
  })

  it('#76: nobody named pays in full or not at all', async () => {
    await received('Lead', 3)
    const sale = await draft({ Lead: 1 })
    expect(await refused(await issue(sale))).toEqual([409, 'unpaid'])
    expect(await refused(await pay(sale, 500, { owedMinor: 900 }))).toEqual([409, 'debt_changed'])
    expect(await refused(await pay(sale, 1000, { owedMinor: 900 }))).toEqual([409, 'debt_changed'])
    expect(await onHand('Lead')).toBe(3)

    // Given for nothing, there is nothing to pay.
    const free = await answered<Invoice>(
      await practice.request(desk, `/invoices/${sale.id}/discount`, {
        method: 'PUT',
        headers: ifMatch(sale),
        body: { discount: { type: 'percent', percent: 100, reason: 'A gift' } },
      }),
    )
    expect(await answered<Invoice>(await issue(free))).toMatchObject({ status: 'issued', totalMinor: 0 })
    expect(await onHand('Lead')).toBe(2)
  })

  it('#76: what needs a prescription is marked in the search and never sold', async () => {
    await received('Antibiotic', 5)
    const { products: listed } = await answered<SaleProducts>(await practice.request(desk, '/sales/products'))
    expect(listed.find(({ id }) => id === products.Antibiotic)).toMatchObject({ needsPrescription: true, onHand: 5 })
    const line = { id: uuidv7(), ...lineOf('Antibiotic', 1) }
    expect(await refused(await start({ visitId: null, clientId: null, line }))).toEqual([
      409,
      'vetora.needs_prescription',
    ])
    const unknown = { id: uuidv7(), productId: uuidv7(), quantity: 1 }
    expect((await start({ visitId: null, clientId: null, line: unknown })).status).toBe(404)
  })

  it('#76: more than there is is refused by its line, and the last piece is sold once', async () => {
    await received('Shampoo', 1)
    const tooMuch = await draft({ Shampoo: 2 })
    expect(await refused(await pay(tooMuch, 1400))).toEqual([409, 'more_than_on_hand'])
    const [one, two] = [await draft({ Shampoo: 1 }), await draft({ Shampoo: 1 })]
    const answers = await Promise.all([pay(one, 700), pay(two, 700)])
    expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 409])
    expect(await onHand('Shampoo')).toBe(0)
  })

  it('#76: a registered client can be named, and owe the rest', async () => {
    await received('Toy', 10)
    const clientId = await registered()
    const sale = await draft({ Toy: 2 })
    const name = (stored: Invoice, id: string | null) =>
      practice.request(desk, `/invoices/${stored.id}/client`, {
        method: 'PUT',
        headers: ifMatch(stored),
        body: { clientId: id },
      })
    expect((await name(sale, uuidv7())).status).toBe(404)
    const named = await answered<Invoice>(await name(sale, clientId))
    expect(named.clientId).toBe(clientId)
    expect((await name(sale, null)).status).toBe(412)
    expect(await answered<Invoice>(await pay(named, 400, { owedMinor: 1000 }))).toMatchObject({ remainderMinor: 600 })
    expect(await balanceOf(clientId)).toEqual([600, 0])

    const visit = await startVisit(practice, vet, dog)
    const line = { id: uuidv7(), ...lineOf('Toy', 1) }
    const own = await answered<Invoice>(
      await start({ visitId: visit.id, patientId: visit.patientId, clientId: visit.clientId, line }),
    )
    expect((await name(own, null)).status).toBe(409)
    // #77: a product on a visit's invoice leaves the stock as the invoice is issued.
    expect(await onHand('Toy')).toBe(8)
    expect((await issue(own)).status).toBe(200)
    expect(await onHand('Toy')).toBe(7)
  })

  it('#77: a part return: the stock back in its batch, the money too much refunded, and the sale issued again', async () => {
    const batch = await received('Bowl', 10)
    const paid = await sold({ Bowl: 3 })
    expect(await batchesOf('Bowl')).toEqual({ [batch.number]: 7 })
    const id = uuidv7()
    const again = await correct(paid, id)
    expect(again).toMatchObject({ id, status: 'draft', paidMinor: 900, clientId: null, lines: [{ batches: [] }] })
    expect(await batchesOf('Bowl')).toEqual({ [batch.number]: 10 })
    const less = await answered<Invoice>(
      await practice.request(desk, `/invoices/${id}/lines/${again.lines[0]?.id}/quantity`, {
        method: 'PUT',
        headers: ifMatch(again),
        body: { quantity: 2 },
      }),
    )
    expect(await refused(await issue(less))).toEqual([409, 'overpaid'])
    expect((await giveBack(less, 300, { login: vet })).status).toBe(403)
    expect(await refused(await giveBack(less, 1000))).toEqual([409, 'refund_above'])
    const refundId = uuidv7()
    const settled = await answered<Invoice>(await giveBack(less, 300, { id: refundId }))
    expect(await answered<Invoice>(await giveBack(less, 300, { id: refundId }))).toMatchObject({ paidMinor: 600 })
    // The id of another refund: of more, or of another sale.
    const elsewhere = await correct(await sold({ Bowl: 1 }))
    expect((await giveBack(less, 200, { id: refundId })).status).toBe(409)
    expect((await giveBack(elsewhere, 300, { id: refundId })).status).toBe(409)
    expect((await discard(await answered<Invoice>(await giveBack(elsewhere, 300)))).status).toBe(204)

    // The batch was set aside meanwhile: what the client kept is still sold from it.
    await migrator.query(`update ${schema()}.lot set status = 'quarantined' where id = $1`, [batch.id])
    const other = await received('Bowl', 5)
    const shown = await answered<Invoice>(await practice.request(desk, `/invoices/${id}`))
    expect(shown.lines[0]?.available).toBe(8)
    const issued = await answered<Invoice>(await issue(settled))
    expect(issued).toMatchObject({ status: 'issued', totalMinor: 600, paidMinor: 600, remainderMinor: 0 })
    expect(issued.lines[0]?.batches).toEqual([{ number: batch.number, expiryOn: batch.expiryOn }])
    expect(await batchesOf('Bowl')).toEqual({ [batch.number]: 8, [other.number]: 5 })
    expect((await answered<Invoice>(await practice.request(desk, `/invoices/${paid.id}`))).lines[0]?.batches).toEqual([
      { number: batch.number, expiryOn: batch.expiryOn },
    ])
    // Issued, its money is not given back but by another correction.
    expect((await giveBack(issued, 100)).status).toBe(409)
  })

  it('#77, RX-1: a correction takes again what its client had, whatever its expiry, and the rest from what can be used', async () => {
    const late = await received('Brush', 5, 5)
    const paid = await sold({ Brush: 2 })
    const good = await received('Brush', 5, 60)
    // A lot that has moved keeps its expiry, so the days that pass are written past that rule.
    await migrator.query(`alter table ${schema()}.lot disable trigger freeze_lot`)
    await migrator.query(`update ${schema()}.lot set expiry_on = '2026-01-31' where id = $1`, [late.id])
    await migrator.query(`alter table ${schema()}.lot enable trigger freeze_lot`)
    const again = await correct(paid)
    expect(again.lines[0]).toMatchObject({ quantity: 2, available: 7 })
    const more = (quantity: number, stored: Invoice) =>
      practice.request(desk, `/invoices/${stored.id}/lines/${stored.lines[0]?.id}/quantity`, {
        method: 'PUT',
        headers: ifMatch(stored),
        body: { quantity },
      })
    const tooMuch = await answered<Invoice>(await more(8, again))
    const owed = tooMuch.remainderMinor
    expect(await refused(await pay(tooMuch, owed))).toEqual([409, 'more_than_on_hand'])
    const four = await answered<Invoice>(await more(4, tooMuch))
    const issued = await answered<Invoice>(await pay(four, four.remainderMinor))
    expect(issued.lines[0]?.batches.map(({ number }) => number)).toEqual([late.number, good.number])
    expect(await batchesOf('Brush')).toEqual({ [late.number]: 3, [good.number]: 3 })
  })

  it('#77: a whole return ends cancelled, once the money is refunded; a client keeps theirs as a Prepayment', async () => {
    await received('Lead', 5)
    const before = await onHand('Lead')
    const emptied = await removeLine(await correct(await sold({ Lead: 1 })))
    expect(await refused(await discard(emptied))).toEqual([409, 'paid'])
    const settled = await answered<Invoice>(await giveBack(emptied, 900))
    expect((await discard(settled)).status).toBe(204)
    expect((await discard(settled)).status).toBe(204)
    const gone = await answered<Invoice>(await practice.request(desk, `/invoices/${settled.id}`))
    expect(gone).toMatchObject({ status: 'discarded', number: null, paidMinor: 0 })
    expect((await addLine(gone, 'Lead', 1)).status).toBe(404)
    expect(await onHand('Lead')).toBe(before)

    const clientId = await registered()
    const sale = await draft({ Lead: 1 }, clientId)
    const paid = await answered<Invoice>(await pay(sale, 900))
    expect((await discard(paid)).status).toBe(409)
    expect((await discard(await correct(paid))).status).toBe(204)
    expect(await balanceOf(clientId)).toEqual([-900, 900])
    expect(await onHand('Lead')).toBe(before)
  })

  it("#77: the day's list has the sales and every draft, not what was corrected or cancelled, nor a visit's", async () => {
    await received('Toy', 5)
    const before = new Set((await salesToday()).map(({ id }) => id))
    const open = await draft({ Toy: 1, Bowl: 1 })
    const paid = await sold({ Toy: 1 })
    const corrected = await sold({ Toy: 1 })
    const instead = await correct(corrected)
    const cancelled = await draft({ Toy: 1 })
    expect((await discard(cancelled)).status).toBe(204)
    const own = (await salesToday()).filter(({ id }) => !before.has(id))
    expect(own.map(({ id }) => id)).toEqual([instead.id, open.id, paid.id])
    expect(own[1]).toMatchObject({ status: 'draft', number: null, client: null, totalMinor: 800, remainderMinor: 800 })
    expect(own[1]?.items.map(({ en }) => en)).toEqual(['Toy', 'Bowl'])
    expect(own[2]).toMatchObject({ number: paid.number, by: { id: desk.userId }, remainderMinor: 0 })
    expect(before.size).toBeGreaterThan(0)
    const past = await answered<Sales>(await practice.request(desk, '/sales?day=2026-01-05'))
    expect(past.sales.every(({ status }) => status === 'draft')).toBe(true)
  })
})
