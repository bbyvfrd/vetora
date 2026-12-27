import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { missingRowOf, ruleOf } from './errors.js'
import { migrate } from './migrator.js'
import {
  asPractice,
  databaseTestsEnabled,
  provisionTestPractice,
  refusalOf,
  resetTestDatabase,
  type TestDatabaseUrls,
  type TestPractice,
  testDatabaseUrls,
} from './test-support.js'

/**
 * What a sale takes from stock and what is paid of it (#76, #77; spec #75; BL-1, IN-3, ADR 0014), seam 1: what the database itself
 * guarantees, through the practice role as a request writes, whatever the code does.
 */

const CHECK_VIOLATION = '23514'

describe.skipIf(!databaseTestsEnabled())('sales (#76, #77, seam 1)', () => {
  let urls: TestDatabaseUrls
  let migrator: pg.Client
  /** vetora_app on vetora_test: what a request sees. */
  let app: pg.Client
  let practice: TestPractice
  let schema: string
  let locationId: string
  let store: string

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = new pg.Client({ connectionString: urls.migrator, application_name: 'sales.test' })
    await migrator.connect()
    await migrator.query("select set_config('app.migration', 'sales.test', false)")
    app = new pg.Client({ connectionString: urls.app, application_name: 'sales.test app' })
    await app.connect()
    practice = await provisionTestPractice(urls)
    schema = pg.escapeIdentifier(practice.schema)
    const { rows } = await migrator.query<{ id: string; location_id: string }>(
      `select id, location_id from ${schema}.stock_location`,
    )
    store = rows[0]?.id as string
    locationId = rows[0]?.location_id as string
  }, 30_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
    await app?.end()
  })

  const asManager = <T>(run: (client: pg.Client) => Promise<T>) => asPractice(app, practice, run)

  async function insert(client: pg.Client, table: string, row: Record<string, unknown>): Promise<string> {
    const columns = Object.keys(row)
    const { rows } = await client.query<{ id: string }>(
      `insert into ${schema}.${table} (${columns.join(', ')})
       values (${columns.map((_, index) => `$${index + 1}`).join(', ')}) returning id`,
      Object.values(row),
    )
    return rows[0]?.id as string
  }

  let made = 0
  /** A product and a lot of it with ten on hand. */
  const stocked = (options: { requiresPrescription?: boolean; isControlled?: boolean; expiryOn?: string } = {}) =>
    asManager(async (client) => {
      const { isControlled = false, requiresPrescription = isControlled, expiryOn = '2028-05-31' } = options
      made += 1
      const productId = await insert(client, 'product', {
        kind: 'retail',
        name_en: `Product ${made}`,
        stock_unit: 'piece',
        is_controlled: isControlled,
        requires_prescription: requiresPrescription,
        current_price_minor: 100,
      })
      return { productId, lotId: await lotOf(client, productId, expiryOn) }
    })
  /** Another lot of a product, with ten on hand. */
  async function lotOf(client: pg.Client, productId: string, expiryOn = '2028-05-31') {
    made += 1
    const lotId = await insert(client, 'lot', {
      product_id: productId,
      lot_number: `S-${made}`,
      expiry_on: expiryOn,
      received_at: new Date(),
      stock_location_id: store,
    })
    await insert(client, 'stock_movement', {
      location_id: locationId,
      lot_id: lotId,
      quantity_delta: 10,
      kind: 'adjustment',
    })
    return lotId
  }
  type Stocked = Awaited<ReturnType<typeof stocked>>

  const move = (
    client: pg.Client,
    lotId: string,
    lineId: string,
    delta: number,
    kind = delta < 0 ? 'sale' : 'return',
  ) =>
    insert(client, 'stock_movement', {
      location_id: locationId,
      lot_id: lotId,
      quantity_delta: delta,
      kind,
      invoice_line_id: lineId,
    })

  /** A draft that sells `quantity` of a product at 1,00 to nobody named. */
  async function draft(client: pg.Client, { productId }: Pick<Stocked, 'productId'>, quantity = 2) {
    return withLine(client, await insert(client, 'invoice', { location_id: locationId }), { productId }, quantity)
  }
  async function withLine(
    client: pg.Client,
    invoiceId: string,
    { productId }: Pick<Stocked, 'productId'>,
    quantity: number,
  ) {
    const lineId = await insert(client, 'invoice_line', {
      invoice_id: invoiceId,
      kind: 'sale',
      product_id: productId,
      description_en: 'Product',
      quantity,
      unit_price_minor: 100,
      total_minor: quantity * 100,
      sort: 1,
    })
    return { invoiceId, lineId, totalMinor: quantity * 100 }
  }
  type Draft = Awaited<ReturnType<typeof draft>>

  /** Issue it with its charge, and `paidMinor` of it paid. */
  async function issue(client: pg.Client, { invoiceId, totalMinor }: Draft, paidMinor = totalMinor) {
    await client.query(
      `update ${schema}.invoice set status = 'issued', number = ${schema}.next_invoice_number(), issued_at = now() where id = $1`,
      [invoiceId],
    )
    await insert(client, 'ledger_entry', { kind: 'charge', amount_minor: totalMinor, invoice_id: invoiceId })
    if (paidMinor === 0) return
    const paymentId = await insert(client, 'payment', {
      location_id: locationId,
      method: 'cash',
      amount_minor: paidMinor,
      business_date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baku' }).format(new Date()),
      received_by: practice.managerId,
    })
    await insert(client, 'ledger_entry', { kind: 'payment', amount_minor: -paidMinor, payment_id: paymentId })
    await insert(client, 'payment_allocation', {
      payment_id: paymentId,
      invoice_id: invoiceId,
      amount_minor: paidMinor,
    })
  }

  it('#76, IN-3: an issued sale has taken its lines from stock, whole and no more (vetora.incomplete_sale)', async () => {
    const goods = await stocked()
    for (const deltas of [[], [-1], [-2, -1], [-3, 1]]) {
      const refused = await refusalOf(
        asManager(async (client) => {
          const sale = await draft(client, goods)
          for (const delta of deltas) await move(client, goods.lotId, sale.lineId, delta)
          await issue(client, sale)
        }),
      )
      const complete = deltas.reduce((sum, delta) => sum + delta, 0) === -2
      expect(complete ? refused : ruleOf(refused), String(deltas)).toBe(complete ? undefined : 'vetora.incomplete_sale')
      if (!complete) expect(missingRowOf(refused)).toBe('stock_movement')
    }
    // A draft takes nothing.
    const early = await refusalOf(
      asManager(async (client) => move(client, goods.lotId, (await draft(client, goods)).lineId, -2)),
    )
    expect(ruleOf(early)).toBe('vetora.incomplete_sale')
  })

  it('#76, BL-1: a sale to nobody named is paid in full when it is issued (vetora.incomplete_sale)', async () => {
    const goods = await stocked()
    for (const paidMinor of [0, 100]) {
      const refused = await refusalOf(
        asManager(async (client) => {
          const sale = await draft(client, goods)
          await move(client, goods.lotId, sale.lineId, -2)
          await issue(client, sale, paidMinor)
        }),
      )
      expect(ruleOf(refused)).toBe('vetora.incomplete_sale')
      expect(missingRowOf(refused)).toBe('payment_allocation')
    }
  })

  it('#76: what needs a prescription, an expired lot and another product are refused as they are sold', async () => {
    const goods = await stocked()
    const sell = (from: Stocked, lotId = from.lotId) =>
      refusalOf(asManager(async (client) => move(client, lotId, (await draft(client, from)).lineId, -2)))
    expect(ruleOf(await sell(await stocked({ requiresPrescription: true })))).toBe('vetora.needs_prescription')
    expect(ruleOf(await sell(await stocked({ isControlled: true })))).toBe('vetora.needs_prescription')
    expect(ruleOf(await sell(await stocked({ expiryOn: '2026-01-31' })))).toBe('vetora.lot_not_usable')
    expect(ruleOf(await sell(goods, (await stocked()).lotId))).toBe('vetora.lot_not_usable')
  })

  it('#76: a sale takes and a return gives, each for a line, and a sale line names no lot (checks)', async () => {
    const goods = await stocked()
    const attempts = [
      async (client: pg.Client) => move(client, goods.lotId, (await draft(client, goods)).lineId, 2, 'sale'),
      async (client: pg.Client) => move(client, goods.lotId, (await draft(client, goods)).lineId, -2, 'return'),
      async (client: pg.Client) =>
        insert(client, 'invoice_line', {
          invoice_id: (await draft(client, goods)).invoiceId,
          kind: 'sale',
          product_id: goods.productId,
          lot_id: goods.lotId,
          description_en: 'Product',
          quantity: 1,
          unit_price_minor: 100,
          total_minor: 100,
          sort: 2,
        }),
    ]
    for (const attempt of attempts) {
      expect(await refusalOf(asManager(attempt))).toMatchObject({ code: CHECK_VIOLATION })
    }
    const forNoLine = { location_id: locationId, lot_id: goods.lotId, quantity_delta: -1, kind: 'sale' }
    expect(ruleOf(await refusalOf(asManager((client) => insert(client, 'stock_movement', forNoLine))))).toBe(
      'vetora.lot_not_usable',
    )
  })

  it("#77, IN-3: a void sale has given its stock back, to the lots it came from, and its draft's client stays the same", async () => {
    const goods = await stocked()
    const other = await stocked()
    const sale = await asManager(async (client) => {
      const made = await draft(client, goods)
      await move(client, goods.lotId, made.lineId, -2)
      await issue(client, made, 0)
      await insert(client, 'payment_allocation', {
        invoice_id: made.invoiceId,
        amount_minor: made.totalMinor,
        payment_id: await paidWith(client, made.totalMinor),
      })
      return made
    })
    /** Void it as the correction does, with `back` returned to the lot; the draft in its place. */
    const correct = async (client: pg.Client, back: number, lotId = goods.lotId) => {
      const instead = await insert(client, 'invoice', { location_id: locationId })
      await client.query(
        `update ${schema}.invoice set status = 'void', void_reason = 'Returned', replaced_by_invoice_id = $2 where id = $1`,
        [sale.invoiceId, instead],
      )
      await insert(client, 'ledger_entry', {
        kind: 'charge_reversal',
        amount_minor: -sale.totalMinor,
        invoice_id: sale.invoiceId,
      })
      const { rows } = await client.query<{ id: string; payment_id: string }>(
        `select id, payment_id from ${schema}.payment_allocation where invoice_id = $1`,
        [sale.invoiceId],
      )
      const [{ id, payment_id } = { id: '', payment_id: '' }] = rows
      const allocation = { payment_id, invoice_id: sale.invoiceId, amount_minor: -sale.totalMinor }
      await insert(client, 'payment_allocation', { ...allocation, reverses_allocation_id: id })
      await insert(client, 'payment_allocation', { payment_id, invoice_id: instead, amount_minor: sale.totalMinor })
      if (back > 0) await move(client, lotId, sale.lineId, back)
      return instead
    }
    for (const back of [0, 1, 3]) {
      const refused = await refusalOf(asManager((client) => correct(client, back)))
      expect(ruleOf(refused), String(back)).toBe('vetora.incomplete_sale')
    }
    expect(ruleOf(await refusalOf(asManager((client) => correct(client, 2, other.lotId))))).toBe(
      'vetora.lot_not_usable',
    )

    const instead = await asManager((client) => correct(client, 2))
    // Neither to a client the void one never had, nor cancelled with money still held for it.
    const discarded = (client: pg.Client) =>
      client.query(`update ${schema}.invoice set status = 'discarded' where id = $1`, [instead])
    const named = (client: pg.Client) =>
      client.query(`update ${schema}.invoice set client_id = $2 where id = $1`, [instead, clientId])
    const clientId = await asManager((client) =>
      insert(client, 'client', {
        kind: 'person',
        first_name: 'Aysel',
        last_name: 'Quliyeva',
        preferred_language: 'az',
      }),
    )
    expect(ruleOf(await refusalOf(asManager(named)))).toBe('vetora.incomplete_void')
    expect(ruleOf(await refusalOf(asManager(discarded)))).toBe('vetora.incomplete_sale')

    // Set aside meanwhile, the lot gives again what the client had of it, and no more; the rest is from another.
    const second = await asManager((client) => lotOf(client, goods.productId))
    await asManager((client) =>
      client.query(`update ${schema}.lot set status = 'quarantined' where id = $1`, [goods.lotId]),
    )
    const again = (client: pg.Client, quantity: number, taken: [string, number][]) =>
      withLine(client, instead, goods, quantity).then(async (line) => {
        for (const [lotId, delta] of taken) await move(client, lotId, line.lineId, delta)
        await issue(client, line, 0)
      })
    for (const taken of [
      [[goods.lotId, -3]],
      [
        [goods.lotId, -2],
        [goods.lotId, -1],
      ],
    ] as [string, number][][]) {
      expect(ruleOf(await refusalOf(asManager((client) => again(client, 3, taken))))).toBe('vetora.lot_not_usable')
    }
    await asManager((client) =>
      again(client, 2, [
        [goods.lotId, -1],
        [second, -1],
      ]),
    )
  })

  const paidWith = async (client: pg.Client, amountMinor: number) => {
    const paymentId = await insert(client, 'payment', {
      location_id: locationId,
      method: 'cash',
      amount_minor: amountMinor,
      business_date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baku' }).format(new Date()),
      received_by: practice.managerId,
    })
    await insert(client, 'ledger_entry', { kind: 'payment', amount_minor: -amountMinor, payment_id: paymentId })
    return paymentId
  }
})
