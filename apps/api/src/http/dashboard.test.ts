import type { Dashboard, DebtListPreview, Invoice, RevenueEntries, StockPlaces } from '@vetora/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadProducts, loadServices, receiveStock } from '../modules/inventory/index.js'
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
import { type ApiPractice, dateInBaku, type Login, provisionApiPractice } from '../test-support.js'

/**
 * The owner's daily view through the API (spec #113, ADR 0022), seam 2: each figure against the ledger, the payments and
 * the deliveries behind it, at two branches (#114), and the entries the revenue is made of (#115). The cases are one
 * day of a clinic, in order.
 */
describe.skipIf(!databaseTestsEnabled())('the daily view (#114, #115, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  let desk: Login
  let vet: Login
  let assistant: Login
  let dog: string
  let consultation: string
  let store: string
  const products = {} as Record<string, string>
  const branch = uuidv7()
  const today = dateInBaku(0)
  const schema = () => ident(practice.schema)

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'dashboard.test')
    await migrator.query("select set_config('app.migration', 'dashboard.test', false)")
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    desk = await practice.addStaff('desk', ['receptionist'])
    vet = await practice.addStaff('vet', ['veterinarian'])
    assistant = await practice.addStaff('assistant', ['assistant'])
    const practiceCode = practice.slug
    const priced = (en: string, kind: 'drug' | 'retail', priceMinor: number) => ({
      names: { en },
      kind,
      stockUnit: 'piece' as const,
      isControlled: false,
      requiresPrescription: kind === 'drug',
      priceMinor,
      currency: 'AZN' as const,
      doses: [],
    })
    await loadProducts({
      migratorUrl: urls.migrator,
      practiceCode,
      products: [priced('Vaccine', 'drug', 1000), priced('Collar', 'retail', 1200), priced('Swab', 'drug', 100)],
    })
    await loadServices({
      migratorUrl: urls.migrator,
      practiceCode,
      services: [{ names: { en: 'Consultation' }, category: 'consultation', priceMinor: 2500, currency: 'AZN' }],
    })
    const { rows } = await migrator.query<{ id: string; name_en: string }>(
      `select id, name_en from ${schema()}.product`,
    )
    for (const { id, name_en } of rows) products[name_en] = id
    const read = async (path: string) => (await practice.request(desk, path)).json()
    consultation = ((await read('/services')) as { services: { id: string }[] }).services[0]?.id as string
    const { species } = (await read('/species')) as { species: { id: string; code: string }[] }
    dog = species.find(({ code }) => code === 'dog')?.id as string
    await migrator.query(`insert into ${schema()}.location (id, name) values ($1, 'Second branch')`, [branch])
    store = ((await read('/stock/places')) as StockPlaces).places[0]?.name as string
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  const answered = async <T>(response: Response | Promise<Response>): Promise<T> => {
    const answer = await response
    expect(answer.status).toBe(200)
    return (await answer.json()) as T
  }
  const dashboard = (from = today, to = today) =>
    answered<Dashboard>(practice.request(practice.manager, `/dashboard?from=${from}&to=${to}`))
  const revenueOf = (from = today, to = today) =>
    answered<RevenueEntries>(practice.request(practice.manager, `/dashboard/revenue?from=${from}&to=${to}`))

  type Owner = { clientId: string; patientId: string; phone: string }
  let phones = 0
  async function registered(lastName: string): Promise<Owner> {
    phones += 1
    const phone = `050 000 00 0${phones}`
    const client = { type: 'new', id: uuidv7(), firstName: 'Aysel', lastName, phone, preferredLanguage: 'az' }
    const patient = { type: 'new', id: uuidv7(), name: 'Şəkər', speciesId: dog, sex: 'female' }
    await answered(practice.request(desk, '/registrations', { method: 'PUT', body: { client, patient } }))
    return { clientId: client.id, patientId: patient.id, phone }
  }
  const at = (location?: string) => (location ? { location } : {})
  const change = (invoice: Invoice, path: string, method: 'POST' | 'PUT' = 'POST', body?: object, location?: string) =>
    answered<Invoice>(
      practice.request(desk, `/invoices/${invoice.id}/${path}`, {
        method,
        headers: { 'if-match': `"${invoice.version}"` },
        ...(body ? { body } : {}),
        ...at(location),
      }),
    )
  /** An issued invoice of consultations at 25,00 ₼ and what `give` adds to its visit. */
  async function charged({ clientId, patientId }: Owner, quantity: number, give?: object, location?: string) {
    const visitId = uuidv7()
    const ids = { client: { type: 'existing', id: clientId }, patient: { type: 'existing', id: patientId } }
    await answered(practice.request(vet, `/visits/${visitId}`, { method: 'PUT', body: ids, ...at(location) }))
    const line = { id: uuidv7(), serviceId: consultation, quantity }
    let draft = await answered<Invoice>(
      practice.request(desk, `/invoices/${uuidv7()}`, {
        method: 'PUT',
        body: { visitId, patientId, clientId, line },
        ...at(location),
      }),
    )
    if (give) {
      const path = `/visits/${visitId}/administrations/${uuidv7()}`
      await answered(practice.request(assistant, path, { method: 'PUT', body: give, ...at(location) }))
      draft = await answered<Invoice>(practice.request(desk, `/invoices/${draft.id}`, at(location)))
    }
    return change(draft, 'issue', 'POST', undefined, location)
  }
  /** What a client pays of what they owe. */
  const pay = (
    clientId: string,
    amountMinor: number,
    owedMinor: number,
    { method = 'cash', location, id = uuidv7() }: { method?: string; location?: string; id?: string } = {},
  ) =>
    answered(
      practice.request(desk, `/clients/${clientId}/payments/${id}`, {
        method: 'PUT',
        body: { amountMinor, owedMinor, method, receivedMinor: null, fiscalReceiptNumber: null },
        ...at(location),
      }),
    )
  const receive = async (
    product: string,
    lotNumber: string,
    expiresIn: number,
    quantity: number,
    cost: number | null,
  ) => {
    const outcome = await receiveStock({
      migratorUrl: urls.migrator,
      practiceCode: practice.slug,
      receivedBy: practice.managerHandle,
      delivery: {
        documentNumber: uuidv7(),
        supplier: 'Vetfarm',
        stockLocation: store,
        lines: [
          {
            product,
            lotNumber,
            expiryOn: dateInBaku(expiresIn),
            quantity,
            costTotalMinor: cost,
            currency: 'AZN' as const,
          },
        ],
      },
    })
    expect(outcome.status).toBe('received')
  }
  const lotOf = async (number: string) => {
    const { rows } = await migrator.query<{ id: string }>(
      `select l.id from ${schema()}.lot l join ${schema()}.stock_location s on s.id = l.stock_location_id
        where l.lot_number = $1 and s.location_id = $2`,
      [number, practice.locationId],
    )
    return rows[0]?.id as string
  }

  const partsOf = ({ servicesMinor, medicinesMinor, productsMinor }: Dashboard['branches'][number]['revenue']) => [
    servicesMinor,
    medicinesMinor,
    productsMinor,
  ]
  const sum = (amounts: number[]) => amounts.reduce((total, amount) => total + amount, 0)
  /** Every figure against the rows behind it, whatever the day held. */
  async function expectToTie() {
    const { branches, debt } = await dashboard()
    const total = async (query: string, values: unknown[] = []) =>
      Number((await migrator.query<{ n: string }>(query, values)).rows[0]?.n)
    const s = schema()
    expect(sum(branches.flatMap(({ revenue }) => partsOf(revenue)))).toBe(
      await total(
        `select coalesce(sum(amount_minor), 0) as n from ${s}.ledger_entry
          where kind in ('charge', 'charge_reversal') and (occurred_at at time zone 'Asia/Baku')::date = $1`,
        [today],
      ),
    )
    for (const { id, payments } of branches) {
      const till = await answered<{ totals: object }>(practice.request(desk, `/till?day=${today}`, { location: id }))
      expect(payments).toEqual(till.totals)
    }
    expect(debt.totalMinor).toBe(
      await total(`select coalesce(sum(balance_minor), 0) as n from ${s}.client_balance where balance_minor > 0`),
    )
    expect(sum(branches.map(({ unpaidMinor }) => unpaidMinor)) + debt.openingMinor - debt.heldMinor).toBe(
      debt.totalMinor,
    )
    for (const { id, stock } of branches) {
      // Every movement of a batch, at what the latest delivery that says charged for it (RX-3).
      const { rows } = await migrator.query<{ cost: string }>(
        `select coalesce(sum(round(moved.quantity * c.cost / c.quantity)), 0) as cost
           from (select l.product_id, l.lot_number, l.id, sum(m.quantity_delta) as quantity
                   from ${s}.stock_movement m join ${s}.lot l on l.id = m.lot_id
                  where m.location_id = $1 group by l.id) moved
           join lateral (select r.cost_total_minor as cost, r.quantity from ${s}.goods_receipt_line r
                   join ${s}.lot d on d.id = r.lot_id
                  where d.product_id = moved.product_id and d.lot_number = moved.lot_number
                    and r.cost_total_minor is not null
                  order by r.created_at desc limit 1) c on true`,
        [id],
      )
      expect(stock.costMinor).toBe(Number(rows[0]?.cost))
    }
    return { branches, debt }
  }

  it('is a manager’s alone, for a period of a year at most', async () => {
    for (const login of [desk, vet, assistant]) {
      for (const path of ['/dashboard', '/dashboard/revenue'])
        expect((await practice.request(login, `${path}?from=${today}&to=${today}`)).status).toBe(403)
    }
    for (const query of ['', `?from=${today}&to=${dateInBaku(-1)}`, `?from=${dateInBaku(-366)}&to=${today}`])
      expect((await practice.request(practice.manager, `/dashboard${query}`)).status).toBe(400)
  })

  it('says nothing happened on a day when nothing did, for every branch, the main one first', async () => {
    const empty = await dashboard()
    expect(empty).toEqual({
      today,
      period: { from: today, to: today },
      currency: 'AZN',
      branches: [practice.locationId, branch].map((id) => ({
        id,
        name: expect.any(String),
        revenue: { servicesMinor: 0, medicinesMinor: 0, productsMinor: 0 },
        payments: { cashMinor: 0, cardMinor: 0, transferMinor: 0 },
        unpaidMinor: 0,
        stock: { costMinor: 0, expiredMinor: 0 },
      })),
      debt: { totalMinor: 0, clients: 0, openingMinor: 0, heldMinor: 0 },
      expiring: { count: 0, batches: [] },
      uncosted: { count: 0, batches: [] },
    })
    expect(await revenueOf()).toEqual({ entries: [], more: false })
  })

  it('RX-3, ADR 0022: the stock is each batch at its latest known cost, wherever it was moved; one with none is listed and counts for nothing', async () => {
    // 7.5 qəpik apiece, then 9: the second delivery says what a unit costs, the third does not know.
    await receive('Vaccine', 'V-1', 200, 100, 750)
    await receive('Vaccine', 'V-1', 200, 100, 901)
    await receive('Vaccine', 'V-1', 200, 10, null)
    await receive('Collar', 'C-1', 90, 10, 5000)
    await receive('Collar', 'C-2', 91, 1, 0)
    await receive('Swab', 'S-1', 300, 7, null)
    const place = uuidv7()
    await answered(
      practice.request(assistant, `/stock/places/${place}`, {
        method: 'PUT',
        body: { name: 'Far', kind: 'store' },
        location: branch,
      }),
    )
    await answered(
      practice.request(assistant, `/stock/lots/${await lotOf('C-1')}/transfers/${uuidv7()}`, {
        method: 'PUT',
        body: { placeId: place, quantity: 4 },
      }),
    )
    const { branches, expiring, uncosted } = await dashboard()
    expect(branches.map(({ stock }) => stock)).toEqual([
      // 210 at 9.01 and 6 at 500.
      { costMinor: 1892 + 3000, expiredMinor: 0 },
      { costMinor: 2000, expiredMinor: 0 },
    ])
    expect(expiring.count).toBe(2)
    expect(
      expiring.batches
        .map(({ number, branchId, onHand, costMinor, place: where }) => [number, branchId, onHand, costMinor, where])
        .toSorted(),
    ).toEqual(
      [
        ['C-1', practice.locationId, 6, 3000, store],
        ['C-1', branch, 4, 2000, 'Far'],
      ].toSorted(),
    )
    expect(uncosted).toMatchObject({
      count: 1,
      batches: [{ number: 'S-1', costMinor: null, product: { names: { en: 'Swab' }, unit: 'piece' } }],
    })
  })

  it('a cost is rounded once, and what was used, written off or set aside is counted as the movements left it', async () => {
    await receive('Swab', 'S-2', 300, 48, 1000)
    const lot = await lotOf('S-2')
    const less = (quantity: number) =>
      answered(
        practice.request(assistant, `/stock/lots/${lot}/write-offs/${uuidv7()}`, {
          method: 'PUT',
          body: { quantity, reason: 'Broken' },
        }),
      )
    const before = (await expectToTie()).branches[0]?.stock.costMinor ?? 0
    await less(45)
    await migrator.query(`update ${schema()}.lot set status = 'quarantined' where id = $1`, [lot])
    // Three at 10.00 for 48 are 62.5 qəpik, not three times a price cut short.
    expect((await expectToTie()).branches[0]?.stock.costMinor).toBe(before - 1000 + 63)
    await migrator.query(`update ${schema()}.lot set status = 'active' where id = $1`, [lot])
    await less(3)
    expect((await expectToTie()).branches[0]?.stock.costMinor).toBe(before - 1000)
  })

  it('IN-5: a branch no longer in use has a row while there is anything of it', async () => {
    const closed = uuidv7()
    await migrator.query(`insert into ${schema()}.location (id, name, active) values ($1, 'Closed', false)`, [closed])
    expect((await dashboard()).branches.map(({ id }) => id)).toEqual([practice.locationId, branch])
    await migrator.query(`update ${schema()}.location set active = false where id = $1`, [branch])
    expect((await dashboard()).branches.map(({ id }) => id)).toEqual([practice.locationId, branch])
    await migrator.query(`update ${schema()}.location set active = true where id = $1`, [branch])
  })

  it('expired stock is in the value and named, and comes first among the batches', async () => {
    await migrator.query(`alter table ${schema()}.lot disable trigger freeze_lot`)
    await migrator.query(
      `update ${schema()}.lot set expiry_on = $1 where lot_number = 'C-1' and quantity_on_hand = 6`,
      [dateInBaku(-1)],
    )
    await migrator.query(`alter table ${schema()}.lot enable trigger freeze_lot`)
    const { branches, expiring } = await dashboard()
    expect(branches[0]?.stock).toEqual({ costMinor: 4892, expiredMinor: 3000 })
    expect(expiring.batches[0]).toMatchObject({ number: 'C-1', expiryOn: dateInBaku(-1), onHand: 6 })
  })

  it('BL-6, IN-5: revenue by line and payments by method are each branch’s, a discount taken off and a refund given back', async () => {
    const first = await registered('Məmmədova')
    const given = {
      productId: products.Vaccine,
      lotId: await lotOf('V-1'),
      given: { dose: 2, route: 'subcutaneous' },
      quantity: 2,
    }
    await charged(first, 1, given)
    await pay(first.clientId, 2000, 4500)
    const second = await registered('Quliyeva')
    await charged(second, 2, undefined, branch)
    const paymentId = uuidv7()
    await pay(second.clientId, 5000, 5000, { method: 'card', location: branch, id: paymentId })
    await answered(
      practice.request(desk, `/payments/${paymentId}/refunds/${uuidv7()}`, {
        method: 'PUT',
        body: { amountMinor: 1000, method: 'card', reason: 'Typed wrong' },
        ...at(branch),
      }),
    )

    // A collar sold to nobody named with 10 % off.
    const sale = await answered<Invoice>(
      practice.request(desk, `/invoices/${uuidv7()}`, {
        method: 'PUT',
        body: { visitId: null, clientId: null, line: { id: uuidv7(), productId: products.Collar, quantity: 1 } },
        ...at(branch),
      }),
    )
    const less = await change(
      sale,
      'discount',
      'PUT',
      { discount: { type: 'percent', percent: 10, reason: 'Regular' } },
      branch,
    )
    const paid = { amountMinor: 1080, owedMinor: 1080, method: 'cash', receivedMinor: null, fiscalReceiptNumber: null }
    await change(less, `payments/${uuidv7()}`, 'PUT', paid, branch)

    const { branches, debt } = await expectToTie()
    expect(branches.map(({ revenue }) => partsOf(revenue))).toEqual([
      [2500, 2000, 0],
      [5000, 0, 1080],
    ])
    expect(branches.map(({ payments }) => payments)).toEqual([
      { cashMinor: 2000, cardMinor: 0, transferMinor: 0 },
      { cashMinor: 1080, cardMinor: 4000, transferMinor: 0 },
    ])
    expect(branches.map(({ unpaidMinor }) => unpaidMinor)).toEqual([2500, 1000])
    expect(debt).toEqual({ totalMinor: 3500, clients: 2, openingMinor: 0, heldMinor: 0 })
  })

  it('BL-6: an old debt has no branch, and what is held while an invoice is corrected comes off the whole', async () => {
    const owner = await registered('Əliyeva')
    const rows = [{ ownerName: 'Əliyeva Aysel', phone: owner.phone, amount: '40,50' }]
    const preview = await answered<DebtListPreview>(
      practice.request(practice.manager, '/imports/debts/preview', { method: 'POST', body: { rows } }),
    )
    await answered(
      practice.request(practice.manager, `/imports/${uuidv7()}/debts`, {
        method: 'PUT',
        body: { rows, fileName: 'borclar.csv', totalMinor: 4050, key: preview.key },
      }),
    )
    const paidFor = await charged(owner, 2)
    await pay(owner.clientId, 9050, 9050, { method: 'transfer' })
    await charged(owner, 3)
    const before = await expectToTie()
    expect(before.debt).toEqual({ totalMinor: 11000, clients: 3, openingMinor: 0, heldMinor: 0 })

    // Corrected: its charge is taken off, what was paid of it waits for the draft in its place.
    const draft = await change(paidFor, 'correct', 'POST', { id: uuidv7(), reason: 'Typed wrong' })
    const { branches, debt } = await expectToTie()
    expect(branches[0]?.revenue.servicesMinor).toBe(2500 + 7500)
    expect(branches[0]?.unpaidMinor).toBe(2500 + 7500)
    expect(debt).toEqual({ totalMinor: 6000, clients: 3, openingMinor: 0, heldMinor: 5000 })
    await change(draft, 'issue')
    expect((await expectToTie()).debt).toEqual(before.debt)
  })

  it('#115: the entries come to the revenue, a correction one of its own below zero, and an invoice names its visit', async () => {
    const { branches } = await dashboard()
    const { entries, more } = await revenueOf()
    expect(more).toBe(false)
    for (const { id, revenue } of branches) {
      const parts = entries.filter(({ branchId }) => branchId === id).map(partsOf)
      expect([0, 1, 2].map((part) => sum(parts.map((of) => of[part] ?? 0)))).toEqual(partsOf(revenue))
    }
    expect(entries.map(({ kind, client }) => [kind, client?.lastName ?? null])).toEqual([
      ['charge', 'Əliyeva'],
      ['charge_reversal', 'Əliyeva'],
      ['charge', 'Əliyeva'],
      ['charge', 'Əliyeva'],
      ['charge', null],
      ['charge', 'Quliyeva'],
      ['charge', 'Məmmədova'],
    ])
    const [, reversal, , corrected, sale] = entries
    expect(reversal).toMatchObject({ servicesMinor: -5000, invoice: corrected?.invoice })
    expect(corrected?.invoice.visitId).not.toBeNull()
    expect(sale).toMatchObject({ productsMinor: 1080, invoice: { visitId: null } })
  })

  it('a day is the practice’s, four hours ahead of UTC: an invoice counts in the day it was issued on, and a correction in its own', async () => {
    const before = await dashboard()
    const yesterday = dateInBaku(-1)
    const { entries } = await revenueOf()
    const [first, second] = [entries.at(-1), entries.at(-2)]
    const corrected = entries.findLast(({ client }) => client?.lastName === 'Əliyeva')
    expect(corrected?.invoice).toEqual(entries.find(({ kind }) => kind === 'charge_reversal')?.invoice)
    await migrator.query(`alter table ${schema()}.ledger_entry disable trigger user`)
    // Midnight in Baku is yesterday evening in UTC, on both sides of it.
    for (const [entry, moment] of [
      [first, `${yesterday}T23:59:59+04`],
      [second, `${today}T00:00:00+04`],
      [corrected, `${yesterday}T12:00:00+04`],
    ] as const)
      await migrator.query(`update ${schema()}.ledger_entry set occurred_at = $1 where id = $2`, [moment, entry?.id])
    await migrator.query(`alter table ${schema()}.ledger_entry enable trigger user`)
    expect((await revenueOf(yesterday, yesterday)).entries.map(({ id }) => id)).toEqual([first?.id, corrected?.id])
    const parts = async (from: string, to: string) =>
      (await dashboard(from, to)).branches.map((of) => partsOf(of.revenue))
    expect(await parts(yesterday, yesterday)).toEqual([
      [2500 + 5000, 2000, 0],
      [0, 0, 0],
    ])
    // The reversal stays today's, and the draft in its place was issued today.
    expect(await parts(today, today)).toEqual([
      [7500 - 5000 + 5000, 0, 0],
      [5000, 0, 1080],
    ])
    expect(await parts(yesterday, today)).toEqual(before.branches.map((of) => partsOf(of.revenue)))
    expect((await dashboard(yesterday, yesterday)).debt).toEqual(before.debt)
  })
})
