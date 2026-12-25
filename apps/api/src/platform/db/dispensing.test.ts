import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { missingRowOf, ruleOf } from './errors.js'
import { migrate } from './migrator.js'
import {
  asPractice,
  beginAsPractice,
  databaseTestsEnabled,
  PERMISSION_DENIED,
  provisionTestPractice,
  refusalOf,
  resetTestDatabase,
  type TestDatabaseUrls,
  type TestPractice,
  testDatabaseUrls,
} from './test-support.js'

/**
 * Dispensing (#45; spec #41, "What the database refuses, whatever the code does"; AC-3, RX-1, RX-2, RX-3), seam 1: what
 * the database itself guarantees, through the practice role as a request writes, whatever the API does: which lines and
 * lots can be dispensed, how much, the movement and the invoice line a dispense cannot be without, and the cancel it
 * ends. The API seam is src/http/dispenses.test.ts.
 */

const CHECK_VIOLATION = '23514'
const UNIQUE_VIOLATION = '23505'

/** Today, `days` from now, in the test practice's time zone. */
const dateIn = (days: number, timeZone = 'Asia/Baku') =>
  new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(Date.now() + days * 86_400_000))

describe.skipIf(!databaseTestsEnabled())('dispensing from a lot (#45, seam 1)', () => {
  let urls: TestDatabaseUrls
  /** Two connections as vetora_app: what two requests at once see. */
  let app: pg.Client
  let other: pg.Client
  let migrator: pg.Client
  let practice: TestPractice
  let schema: string
  let vet: string
  /** The practice's location with its Store, and a second one with a store of its own. */
  const here = { locationId: '', storeId: '' }
  const elsewhere = { locationId: '', storeId: '' }
  let productId: string
  let otherProductId: string

  const connected = async (url: string, name: string) => {
    const client = new pg.Client({ connectionString: url, application_name: name })
    await client.connect()
    return client
  }

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connected(urls.migrator, 'dispensing.test')
    await migrator.query("select set_config('app.migration', 'dispensing.test', false)")
    app = await connected(urls.app, 'dispensing.test app')
    other = await connected(urls.app, 'dispensing.test other')
    practice = await provisionTestPractice(urls)
    schema = pg.escapeIdentifier(practice.schema)
    const store = await migrator.query<{ id: string; location_id: string }>(
      `select id, location_id from ${schema}.stock_location`,
    )
    here.storeId = store.rows[0]?.id as string
    here.locationId = store.rows[0]?.location_id as string
    elsewhere.locationId = await insertedId(migrator, `insert into ${schema}.location (name) values ('Elsewhere')`)
    elsewhere.storeId = await insertedId(
      migrator,
      `insert into ${schema}.stock_location (location_id, name, kind) values ($1, 'Store', 'store')`,
      [elsewhere.locationId],
    )
    await asPractice(app, practice, async (client) => {
      vet = await insertedId(
        client,
        `insert into ${schema}.staff_member (id, display_name, roles, synced_at)
         values (uuidv7(), 'Dr. Leyla', '{veterinarian}', now())`,
      )
      productId = await newProduct(client, 'Amoxicillin')
      otherProductId = await newProduct(client, 'Meloxicam')
    })
  }, 30_000)

  afterAll(async () => {
    await practice?.drop()
    await Promise.all([migrator?.end(), app?.end(), other?.end()])
  })

  async function insertedId(client: pg.Client, insert: string, values: unknown[] = []): Promise<string> {
    const row = await client.query<{ id: string }>(`${insert} returning id`, values)
    return row.rows[0]?.id as string
  }

  const newProduct = (client: pg.Client, name: string) =>
    insertedId(
      client,
      `insert into ${schema}.product
         (kind, name_en, stock_unit, is_controlled, requires_prescription, current_price_minor)
       values ('drug', $1, 'tablet', false, true, 50)`,
      [name],
    )

  /** One request as the vet. */
  const as = <T>(run: (client: pg.Client) => Promise<T>) => asPractice(app, practice, run, { actor: vet })
  const run = (sql: string, values: unknown[] = []) => as((client) => client.query(sql, values))

  /** A lot of the product at this location with 100 on hand, expiring in a month, unless told otherwise. */
  async function lotOf({
    product = productId,
    stockLocationId = here.storeId,
    locationId = here.locationId,
    expiresOn = dateIn(30),
    onHand = 100,
    status = 'active',
  } = {}) {
    return as(async (client) => {
      const id = await insertedId(
        client,
        `insert into ${schema}.lot (product_id, lot_number, expiry_on, received_at, stock_location_id, status)
         values ($1, $5, $2, now(), $3, $4)`,
        [product, expiresOn, stockLocationId, status, randomUUID()],
      )
      if (onHand > 0) {
        await client.query(
          `insert into ${schema}.stock_movement (location_id, lot_id, quantity_delta, kind) values ($1, $2, $3, 'adjustment')`,
          [locationId, id, onHand],
        )
      }
      return id
    })
  }

  type Line = { product?: string; quantity?: number; atClinic?: boolean; removed?: boolean }

  /** A visit with a prescription of one line, issued unless told otherwise, and the visit's draft invoice. */
  async function prescribed(
    { product = productId, quantity = 14, atClinic = true, removed = false }: Line = {},
    status = 'issued',
  ) {
    return as(async (client) => {
      const clientId = await insertedId(
        client,
        `insert into ${schema}.client (first_name, last_name, preferred_language) values ('Aysel', 'Məmmədova', 'az')`,
      )
      const patientId = await insertedId(
        client,
        `insert into ${schema}.patient (name, species_id, sex)
         select 'Şəkər', id, 'female' from ${schema}.species where code = 'dog'`,
      )
      const visitId = await insertedId(
        client,
        `insert into ${schema}.encounter (location_id, patient_id, client_id, veterinarian_id) values ($1, $2, $3, $4)`,
        [here.locationId, patientId, clientId, vet],
      )
      const relationshipId = await insertedId(
        client,
        `insert into ${schema}.care_relationship (patient_id, veterinarian_id, established_at, lapses_at)
         values ($1, $2, now() - interval '1 month', now() + interval '11 months')`,
        [patientId, vet],
      )
      const id = await insertedId(
        client,
        `insert into ${schema}.prescription (encounter_id, patient_id, prescriber_id) values ($1, $2, $3)`,
        [visitId, patientId, vet],
      )
      const insertLine = (supplied: boolean, sort: number) =>
        insertedId(
          client,
          `insert into ${schema}.prescription_line
             (prescription_id, product_id, dose_amount, dose_unit, route, frequency, duration_days, quantity,
              dispense_at_clinic, sort)
           values ($1, $2, 1, 'tablet', 'oral', 'twice_a_day', 7, $3, $4, $5)`,
          [id, product, quantity, supplied, sort],
        )
      const lineId = await insertLine(atClinic, 1)
      if (removed) {
        await insertLine(true, 2)
        await client.query(`update ${schema}.prescription_line set removed_at = now() where id = $1`, [lineId])
      }
      if (status !== 'draft') {
        await client.query(
          `update ${schema}.prescription set status = 'issued', issued_at = now(), care_relationship_id = $2 where id = $1`,
          [id, relationshipId],
        )
      }
      if (status === 'cancelled') await client.query(CANCEL(), [id])
      const invoiceId = await insertedId(
        client,
        `insert into ${schema}.invoice (location_id, client_id, patient_id, encounter_id) values ($1, $2, $3, $4)`,
        [here.locationId, clientId, patientId, visitId],
      )
      return { id, lineId, visitId, invoiceId }
    })
  }

  const CANCEL = () =>
    `update ${schema}.prescription set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Wrong medicine' where id = $1`

  type Prescribed = Awaited<ReturnType<typeof prescribed>>

  /** The dispense alone, as the practice role writes it; its id. */
  const insertDispense = (
    client: pg.Client,
    line: Prescribed,
    lotId: string,
    quantity: number,
    { at = here.locationId, when = 'now()' } = {},
  ) =>
    insertedId(
      client,
      `insert into ${schema}.dispense_event (location_id, prescription_line_id, lot_id, quantity, occurred_at, dispensed_by)
       values ($1, $2, $3, $4, ${when}, $5)`,
      [at, line.lineId, lotId, quantity, vet],
    )

  const insertMovement = (client: pg.Client, eventId: string, lotId: string, delta: number, kind = 'dispense') =>
    client.query(
      `insert into ${schema}.stock_movement (location_id, lot_id, quantity_delta, kind, dispense_event_id)
       values ($1, $2, $3, $4, $5)`,
      [here.locationId, lotId, delta, kind, eventId],
    )

  const insertCharge = (
    client: pg.Client,
    { invoiceId }: Pick<Prescribed, 'invoiceId'>,
    eventId: string,
    lotId: string,
    quantity: number,
    product = productId,
  ) =>
    insertedId(
      client,
      `insert into ${schema}.invoice_line
         (invoice_id, kind, product_id, lot_id, dispense_event_id, description_en, quantity, unit_price_minor, total_minor, sort)
       values ($1, 'dispense', $2, $3, $4, 'Amoxicillin', $5::numeric, 50, round($5::numeric * 50), 1)`,
      [invoiceId, product, lotId, eventId, quantity],
    )

  /** A whole dispense as the handler writes it, its movement and its invoice line with it; the ids. */
  async function dispenseWith(client: pg.Client, line: Prescribed, lotId: string, quantity: number, options = {}) {
    const eventId = await insertDispense(client, line, lotId, quantity, options)
    await insertMovement(client, eventId, lotId, -quantity)
    return { eventId, chargeId: await insertCharge(client, line, eventId, lotId, quantity) }
  }
  const dispense = (line: Prescribed, lotId: string, quantity: number, options = {}) =>
    as((client) => dispenseWith(client, line, lotId, quantity, options))

  const balanceOf = async (lotId: string) =>
    Number(
      (await migrator.query<{ q: string }>(`select quantity_on_hand as q from ${schema}.lot where id = $1`, [lotId]))
        .rows[0]?.q,
    )

  const statusOf = async (id: string) =>
    (await migrator.query<{ status: string }>(`select status from ${schema}.prescription where id = $1`, [id])).rows[0]
      ?.status

  it('RX-3: a dispense lowers the balance of its lot, and is written with its movement, its invoice line and an audit row naming the actor', async () => {
    const line = await prescribed()
    const lotId = await lotOf()
    const { eventId } = await dispense(line, lotId, 14)
    expect(await balanceOf(lotId)).toBe(86)
    const audited = await migrator.query(
      `select action, actor_id from ${schema}.audit_event where table_name = 'dispense_event' and row_id = $1`,
      [eventId],
    )
    expect(audited.rows).toEqual([{ action: 'insert', actor_id: vet }])
  })

  it('AC-3: a line is dispensed in parts up to its quantity, and never above it', async () => {
    const line = await prescribed({ quantity: 14 })
    const lotId = await lotOf()
    await dispense(line, lotId, 4)
    expect(ruleOf(await refusalOf(dispense(line, lotId, 11)))).toBe('vetora.more_than_prescribed')
    await dispense(line, lotId, 10)
    expect(ruleOf(await refusalOf(dispense(line, lotId, 0.5)))).toBe('vetora.more_than_prescribed')
    expect(await balanceOf(lotId)).toBe(86)
  })

  it('RX-2: only a live line of an issued prescription that the clinic supplies is dispensed', async () => {
    const lotId = await lotOf()
    for (const [label, line] of [
      ['a draft', await prescribed({}, 'draft')],
      ['a cancelled one', await prescribed({}, 'cancelled')],
      ['a line to buy at a pharmacy', await prescribed({ atClinic: false })],
      ['a removed line', await prescribed({ removed: true })],
    ] as const) {
      expect(ruleOf(await refusalOf(dispense(line, lotId, 1))), label).toBe('vetora.not_dispensable')
    }
    expect(await balanceOf(lotId)).toBe(100)
  })

  it('RX-1: a lot that is expired, put aside, at another location or of another product is refused', async () => {
    const line = await prescribed()
    for (const [label, lotId] of [
      ['expired yesterday', await lotOf({ expiresOn: dateIn(-1) })],
      ['put aside', await lotOf({ status: 'quarantined' })],
      ['elsewhere', await lotOf({ stockLocationId: elsewhere.storeId, locationId: elsewhere.locationId })],
      ['of another product', await lotOf({ product: otherProductId })],
    ] as const) {
      expect(ruleOf(await refusalOf(dispense(line, lotId, 1))), label).toBe('vetora.lot_not_usable')
      expect(await balanceOf(lotId), label).toBe(100)
    }
  })

  it('a lot expiring today, on the practice’s calendar, is still dispensed', async () => {
    const line = await prescribed()
    // Baku is ahead of UTC and Honolulu far behind it: each reads its own date, whichever hour the test runs at.
    for (const timeZone of ['Pacific/Kiritimati', 'Pacific/Honolulu', 'Asia/Baku']) {
      await migrator.query(`update ${schema}.practice_settings set time_zone = $1`, [timeZone])
      const today = await lotOf({ expiresOn: dateIn(0, timeZone) })
      const yesterday = await lotOf({ expiresOn: dateIn(-1, timeZone) })
      await dispense(line, today, 1)
      expect(ruleOf(await refusalOf(dispense(line, yesterday, 1))), timeZone).toBe('vetora.lot_not_usable')
    }
  })

  it('RX-3: more than the lot holds is refused, whatever the line still allows', async () => {
    const line = await prescribed()
    const lotId = await lotOf({ onHand: 3 })
    expect(ruleOf(await refusalOf(dispense(line, lotId, 4)))).toBe('vetora.stock_below_zero')
    expect(await balanceOf(lotId)).toBe(3)
  })

  it('RX-3: a dispense without its movement, or with one of another quantity or lot, is refused at commit', async () => {
    const line = await prescribed()
    const lotId = await lotOf()
    const another = await lotOf()
    for (const [label, movement] of [
      ['none', null],
      ['another quantity', [lotId, -1]],
      ['another lot', [another, -2]],
      ['stock coming in', [lotId, 2]],
    ] as const) {
      const refused = await refusalOf(
        as(async (client) => {
          const eventId = await insertDispense(client, line, lotId, 2)
          if (movement !== null) await insertMovement(client, eventId, movement[0], movement[1])
          await insertCharge(client, line, eventId, lotId, 2)
        }),
      )
      expect(ruleOf(refused), label).toBe('vetora.incomplete_dispense')
      expect(missingRowOf(refused), label).toBe('stock_movement')
    }
  })

  it('AC-3: a dispense without its invoice line, or with one of another quantity, product, lot or visit, is refused at commit', async () => {
    const line = await prescribed()
    const stranger = await prescribed()
    const lotId = await lotOf()
    const another = await lotOf()
    for (const [label, charge] of [
      ['none', null],
      ['another quantity', { line, lotId, quantity: 1, product: productId }],
      ['another product', { line, lotId, quantity: 2, product: otherProductId }],
      ['another lot', { line, lotId: another, quantity: 2, product: productId }],
      ['another visit’s invoice', { line: stranger, lotId, quantity: 2, product: productId }],
    ] as const) {
      const refused = await refusalOf(
        as(async (client) => {
          const eventId = await insertDispense(client, line, lotId, 2)
          await insertMovement(client, eventId, lotId, -2)
          if (charge !== null)
            await insertCharge(client, charge.line, eventId, charge.lotId, charge.quantity, charge.product)
        }),
      )
      expect(ruleOf(refused), label).toBe('vetora.incomplete_dispense')
      expect(missingRowOf(refused), label).toBe('invoice_line')
    }
    expect(await balanceOf(lotId)).toBe(100)
  })

  it('a dispense moves stock once and is charged once', async () => {
    const line = await prescribed()
    const lotId = await lotOf()
    const { eventId } = await dispense(line, lotId, 2)
    const twice = { code: UNIQUE_VIOLATION }
    expect(await refusalOf(as((client) => insertMovement(client, eventId, lotId, -2)))).toMatchObject(twice)
    expect(await refusalOf(as((client) => insertCharge(client, line, eventId, lotId, 2)))).toMatchObject(twice)
  })

  it('the invoice line of a dispense can be neither edited nor removed, while the invoice is a draft or after', async () => {
    const line = await prescribed()
    const { chargeId } = await dispense(line, await lotOf(), 2)
    for (const change of ['removed_at = now()', 'quantity = 1, total_minor = 50']) {
      const refused = await refusalOf(run(`update ${schema}.invoice_line set ${change} where id = $1`, [chargeId]))
      expect(ruleOf(refused), change).toBe('vetora.incomplete_dispense')
      expect(missingRowOf(refused), change).toBe('invoice_line')
    }
  })

  it('a draft that charges a dispense cannot be discarded; one that does not can', async () => {
    const discard = (invoiceId: string) =>
      run(`update ${schema}.invoice set status = 'discarded' where id = $1`, [invoiceId])
    const line = await prescribed()
    await dispense(line, await lotOf(), 2)
    expect(ruleOf(await refusalOf(discard(line.invoiceId)))).toBe('vetora.incomplete_dispense')
    await discard((await prescribed()).invoiceId)
  })

  it('a movement or an invoice line is a dispense’s exactly when it names one', async () => {
    const line = await prescribed()
    const lotId = await lotOf()
    const { eventId } = await dispense(line, lotId, 2)
    const checked = async (work: Promise<unknown>) =>
      expect(await refusalOf(work)).toMatchObject({ code: CHECK_VIOLATION })
    await checked(
      run(
        `insert into ${schema}.stock_movement (location_id, lot_id, quantity_delta, kind) values ($1, $2, -1, 'dispense')`,
        [here.locationId, lotId],
      ),
    )
    await checked(as((client) => insertMovement(client, eventId, lotId, -1, 'adjustment')))
    const charge = (columns: string, values: string) =>
      run(
        `insert into ${schema}.invoice_line
           (invoice_id, description_en, quantity, unit_price_minor, total_minor, sort, ${columns})
         values ($1, 'Amoxicillin', 1, 50, 50, 9, ${values})`,
        [line.invoiceId],
      )
    await checked(charge('kind, product_id, lot_id', `'dispense', '${productId}', '${lotId}'`))
    await checked(charge('kind, dispense_event_id', `'dispense', '${eventId}'`))
    await checked(charge('kind, dispense_event_id', `'other', '${eventId}'`))
  })

  it('what was dispensed is never changed: append only, above zero, neither in the future nor too far back', async () => {
    const line = await prescribed()
    const lotId = await lotOf()
    const { eventId } = await dispense(line, lotId, 2)
    for (const statement of [
      `update ${schema}.dispense_event set quantity = 1 where id = $1`,
      `delete from ${schema}.dispense_event where id = $1`,
    ]) {
      expect(await refusalOf(run(statement, [eventId]))).toMatchObject(PERMISSION_DENIED)
    }
    expect(await refusalOf(dispense(line, lotId, 0))).toMatchObject({ code: CHECK_VIOLATION })
    const at = (when: string) => refusalOf(dispense(line, lotId, 1, { when }))
    expect(await at("now() + interval '1 hour'")).toMatchObject({ code: CHECK_VIOLATION })
    expect(ruleOf(await at("now() - interval '2 days'"))).toBe('vetora.backdated_too_far')
    await dispense(line, lotId, 1, { when: "now() - interval '1 hour'" })
  })

  it('a prescription something was dispensed of cannot be cancelled; one nothing was taken from can', async () => {
    const line = await prescribed()
    await dispense(line, await lotOf(), 2)
    expect(ruleOf(await refusalOf(run(CANCEL(), [line.id])))).toBe('vetora.prescription_dispensed')
    expect(await statusOf(line.id)).toBe('issued')
    const untouched = await prescribed()
    await run(CANCEL(), [untouched.id])
    expect(await statusOf(untouched.id)).toBe('cancelled')
  })

  it('a product’s stock unit is fixed once a lot or a prescription counts in it', async () => {
    const unit = (id: string) => run(`update ${schema}.product set stock_unit = 'ml' where id = $1`, [id])
    const [stocked, ordered, unused] = await as(async (client) => [
      await newProduct(client, 'Stocked'),
      await newProduct(client, 'Ordered'),
      await newProduct(client, 'Unused'),
    ])
    await lotOf({ product: stocked as string, onHand: 0 })
    await prescribed({ product: ordered as string }, 'draft')
    for (const id of [stocked, ordered] as string[]) {
      expect(ruleOf(await refusalOf(unit(id)))).toBe('vetora.frozen_record')
      await run(`update ${schema}.product set stock_unit = stock_unit, current_price_minor = 75 where id = $1`, [id])
    }
    await unit(unused as string)
  })

  /** `second` on one connection beside `first`, committed on another once `second` waits for its lock. */
  async function beside(first: (client: pg.Client) => Promise<unknown>, second: () => Promise<unknown>) {
    const pid = (await app.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid
    await beginAsPractice(other, practice, { actor: vet })
    await first(other)
    const refused = refusalOf(second())
    try {
      await expect
        .poll(
          async () => (await migrator.query('select 1 from pg_locks where pid = $1 and not granted', [pid])).rowCount,
        )
        .toBe(1)
    } finally {
      await other.query('commit')
    }
    return refused
  }

  it('AC-3: of two dispenses of one line at once, the second counts the first', async () => {
    const line = await prescribed({ quantity: 14 })
    const [one, two] = [await lotOf(), await lotOf()]
    const refused = await beside(
      (client) => dispenseWith(client, line, one, 10),
      () => dispense(line, two, 10),
    )
    expect(ruleOf(refused)).toBe('vetora.more_than_prescribed')
    expect([await balanceOf(one), await balanceOf(two)]).toEqual([90, 100])
  })

  it('RX-3: of two dispenses of the last of a lot at once, the second finds it gone', async () => {
    const [first, second] = [await prescribed(), await prescribed()]
    const lotId = await lotOf({ onHand: 5 })
    const refused = await beside(
      (client) => dispenseWith(client, first, lotId, 5),
      () => dispense(second, lotId, 5),
    )
    expect(ruleOf(refused)).toBe('vetora.stock_below_zero')
    expect(await balanceOf(lotId)).toBe(0)
  })

  it('a stock unit changed beside the product’s first lot waits for it and is refused', async () => {
    const product = await as((client) => newProduct(client, 'Just received'))
    const refused = await beside(
      (client) =>
        client.query(
          `insert into ${schema}.lot (product_id, lot_number, expiry_on, received_at, stock_location_id)
           values ($1, 'FIRST-1', $2, now(), $3)`,
          [product, dateIn(30), here.storeId],
        ),
      () => run(`update ${schema}.product set stock_unit = 'ml' where id = $1`, [product]),
    )
    expect(ruleOf(refused)).toBe('vetora.frozen_record')
  })

  it('a cancel beside a dispense under way waits for it and is refused, and so is the dispense beside a cancel', async () => {
    const lotId = await lotOf()
    const dispensed = await prescribed()
    const late = await beside(
      (client) => dispenseWith(client, dispensed, lotId, 1),
      () => run(CANCEL(), [dispensed.id]),
    )
    expect(ruleOf(late)).toBe('vetora.prescription_dispensed')
    const cancelled = await prescribed()
    const refused = await beside(
      (client) => client.query(CANCEL(), [cancelled.id]),
      () => dispense(cancelled, lotId, 1),
    )
    expect(ruleOf(refused)).toBe('vetora.not_dispensable')
  })
})
