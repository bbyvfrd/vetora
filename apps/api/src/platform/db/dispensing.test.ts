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
 * Dispensing (#45) and giving in the room (#46; spec #41, "What the database refuses, whatever the code does"; AC-3,
 * RX-1, RX-2, RX-3, HS-3), seam 1: what the database itself guarantees, through the practice role as a request writes,
 * whatever the API does: which lines and lots a medicine can be taken from, how much, the movement and the invoice line
 * the act cannot be without, and the cancels it ends. The API seam is src/http/dispenses.test.ts and
 * administrations.test.ts.
 */

const CHECK_VIOLATION = '23514'
const UNIQUE_VIOLATION = '23505'

/** Today, `days` from now, in the test practice's time zone. */
const dateIn = (days: number, timeZone = 'Asia/Baku') =>
  new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(Date.now() + days * 86_400_000))

describe.skipIf(!databaseTestsEnabled())('taking medicines from a lot (#45, #46, seam 1)', () => {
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

  const newProduct = (client: pg.Client, name: string, controlled = false) =>
    insertedId(
      client,
      `insert into ${schema}.product
         (kind, name_en, stock_unit, is_controlled, requires_prescription, current_price_minor)
       values ('drug', $1, 'tablet', $2, true, 50)`,
      [name, controlled],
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

  describe('given in the room (#46)', () => {
    /** A visit nothing stands in the way of cancelling, with its draft invoice. */
    const visited = () => prescribed({}, 'draft')
    type Given = { status?: string; dose?: number | null; at?: string; product?: string; when?: string }

    const insertGiven = (
      client: pg.Client,
      visitId: string,
      lotId: string | null,
      quantity: number | null,
      { status = 'given', dose = 0.4, at = here.locationId, product = productId, when = 'now()' }: Given = {},
    ) =>
      insertedId(
        client,
        `insert into ${schema}.administration
           (location_id, encounter_id, product_id, lot_id, quantity, dose_amount, route, status, occurred_at, performed_by)
         values ($1, $2, $3, $4, $5, $6, 'subcutaneous', $7, ${when}, $8)`,
        [at, visitId, product, lotId, quantity, dose, status, vet],
      )
    const moveGiven = (client: pg.Client, id: string, lotId: string, delta: number) =>
      client.query(
        `insert into ${schema}.stock_movement (location_id, lot_id, quantity_delta, kind, administration_id)
         values ($1, $2, $3, 'administration', $4)`,
        [here.locationId, lotId, delta, id],
      )
    const chargeGiven = (
      client: pg.Client,
      invoiceId: string,
      id: string,
      lotId: string,
      quantity: number,
      product = productId,
    ) =>
      insertedId(
        client,
        `insert into ${schema}.invoice_line
           (invoice_id, kind, product_id, lot_id, administration_id, description_en, quantity, unit_price_minor, total_minor, sort)
         values ($1, 'administration', $2, $3, $4, 'Amoxicillin', $5::numeric, 50, round($5::numeric * 50), 1)`,
        [invoiceId, product, lotId, id, quantity],
      )
    async function giveWith(client: pg.Client, visit: Prescribed, lotId: string, quantity: number, given: Given = {}) {
      const id = await insertGiven(client, visit.visitId, lotId, quantity, given)
      await moveGiven(client, id, lotId, -quantity)
      return { id, chargeId: await chargeGiven(client, visit.invoiceId, id, lotId, quantity) }
    }
    const give = (visit: Prescribed, lotId: string, quantity: number, given: Given = {}) =>
      as((client) => giveWith(client, visit, lotId, quantity, given))
    const DISCARD = () => `update ${schema}.encounter set status = 'discarded' where id = $1`

    it('RX-3: what is given lowers its lot, and is written with its movement, its invoice line and an audit row naming the actor', async () => {
      const lotId = await lotOf()
      const { id } = await give(await visited(), lotId, 1)
      expect(await balanceOf(lotId)).toBe(99)
      const audited = await migrator.query(
        `select actor_id from ${schema}.audit_event where table_name = 'administration' and row_id = $1`,
        [id],
      )
      expect(audited.rows).toEqual([{ actor_id: vet }])
    })

    it('HS-3: without its movement or its invoice line, or with one that differs, it is refused at commit and leaves nothing', async () => {
      const visit = await visited()
      const elsewhereVisit = await visited()
      const lotId = await lotOf()
      const otherLot = await lotOf()
      const cases: [string, (client: pg.Client, id: string) => Promise<unknown>][] = [
        ['stock_movement', (client, id) => chargeGiven(client, visit.invoiceId, id, lotId, 1)],
        [
          'stock_movement',
          async (client, id) => {
            await moveGiven(client, id, lotId, -2)
            await chargeGiven(client, visit.invoiceId, id, lotId, 1)
          },
        ],
        [
          'stock_movement',
          async (client, id) => {
            await moveGiven(client, id, otherLot, -1)
            await chargeGiven(client, visit.invoiceId, id, lotId, 1)
          },
        ],
        ['invoice_line', (client, id) => moveGiven(client, id, lotId, -1)],
        ...(
          [
            [visit.invoiceId, lotId, 2, productId],
            [visit.invoiceId, otherLot, 1, productId],
            [visit.invoiceId, lotId, 1, otherProductId],
            [elsewhereVisit.invoiceId, lotId, 1, productId],
          ] as const
        ).map(
          ([invoiceId, lot, quantity, product]) =>
            [
              'invoice_line',
              async (client: pg.Client, id: string) => {
                await moveGiven(client, id, lotId, -1)
                await chargeGiven(client, invoiceId, id, lot, quantity, product)
              },
            ] as [string, (client: pg.Client, id: string) => Promise<unknown>],
        ),
      ]
      for (const [missing, companions] of cases) {
        const refused = await refusalOf(
          as(async (client) => companions(client, await insertGiven(client, visit.visitId, lotId, 1))),
        )
        expect(ruleOf(refused)).toBe('vetora.incomplete_administration')
        expect(missingRowOf(refused)).toBe(missing)
      }
      expect([await balanceOf(lotId), await balanceOf(otherLot)]).toEqual([100, 100])
      const left = await migrator.query(`select 1 from ${schema}.administration where encounter_id = $1`, [
        visit.visitId,
      ])
      expect(left.rowCount).toBe(0)
    })

    it('RX-1, IN-5: from an expired, quarantined, empty or other location’s lot, or another product’s, it is refused; the last day still counts', async () => {
      const visit = await visited()
      for (const lot of [
        { expiresOn: dateIn(-1) },
        { status: 'quarantined' },
        { product: otherProductId },
        { stockLocationId: elsewhere.storeId, locationId: elsewhere.locationId },
      ]) {
        const refused = await refusalOf(give(visit, await lotOf(lot), 1))
        expect(ruleOf(refused), JSON.stringify(lot)).toBe('vetora.lot_not_usable')
      }
      expect(ruleOf(await refusalOf(give(visit, await lotOf({ onHand: 0 }), 1)))).toBe('vetora.stock_below_zero')
      await give(visit, await lotOf({ expiresOn: dateIn(0) }), 1)
    })

    it('nothing is given at a cancelled visit, and a visit something was given at cannot be cancelled', async () => {
      const lotId = await lotOf()
      const cancelled = await visited()
      await run(DISCARD(), [cancelled.visitId])
      expect(ruleOf(await refusalOf(give(cancelled, lotId, 1)))).toBe('vetora.frozen_record')
      const visit = await visited()
      await give(visit, lotId, 1)
      expect(ruleOf(await refusalOf(run(DISCARD(), [visit.visitId])))).toBe('vetora.visit_has_administrations')
    })

    it('a cancel beside something being given waits for it and is refused', async () => {
      const visit = await visited()
      const lotId = await lotOf()
      const refused = await beside(
        (client) => giveWith(client, visit, lotId, 1),
        () => run(DISCARD(), [visit.visitId]),
      )
      expect(ruleOf(refused)).toBe('vetora.visit_has_administrations')
    })

    it('its invoice line can be neither edited nor removed, nor its draft discarded', async () => {
      const visit = await visited()
      const { chargeId } = await give(visit, await lotOf(), 2)
      for (const change of ['removed_at = now()', 'quantity = 1, total_minor = 50']) {
        const refused = await refusalOf(run(`update ${schema}.invoice_line set ${change} where id = $1`, [chargeId]))
        expect(ruleOf(refused), change).toBe('vetora.incomplete_administration')
      }
      const discarded = run(`update ${schema}.invoice set status = 'discarded' where id = $1`, [visit.invoiceId])
      expect(ruleOf(await refusalOf(discarded))).toBe('vetora.incomplete_administration')
    })

    it('RX-3, HS-3, ADR 0012: a corrected invoice hands every medicine on to the one in its place, which charges it alone (#63)', async () => {
      const visit = await prescribed()
      const lotId = await lotOf()
      const { eventId } = await dispense(visit, lotId, 2)
      const { id: givenId } = await give(visit, lotId, 1)
      await as(async (client) => {
        await client.query(
          `update ${schema}.invoice set status = 'issued', number = ${schema}.next_invoice_number(), issued_at = now() where id = $1`,
          [visit.invoiceId],
        )
        await client.query(
          `insert into ${schema}.ledger_entry (client_id, kind, amount_minor, invoice_id)
           select client_id, 'charge', (select sum(total_minor) from ${schema}.invoice_line where invoice_id = v.id), id
           from ${schema}.invoice v where id = $1`,
          [visit.invoiceId],
        )
      })
      /** Correct it, handing on only what `of` names; the draft's id. */
      const correct = (of: { dispensed?: boolean; given?: boolean }) =>
        as(async (client) => {
          const newId = randomUUID()
          await client.query(
            `update ${schema}.invoice set status = 'void', void_reason = 'Wrong price', replaced_by_invoice_id = $2 where id = $1`,
            [visit.invoiceId, newId],
          )
          await client.query(
            `insert into ${schema}.ledger_entry (client_id, kind, amount_minor, invoice_id)
             select client_id, 'charge_reversal', -amount_minor, invoice_id from ${schema}.ledger_entry
             where invoice_id = $1 and kind = 'charge'`,
            [visit.invoiceId],
          )
          await client.query(
            `insert into ${schema}.invoice (id, location_id, client_id, patient_id, encounter_id)
             select $2, location_id, client_id, patient_id, encounter_id from ${schema}.invoice where id = $1`,
            [visit.invoiceId, newId],
          )
          if (of.dispensed) await insertCharge(client, { invoiceId: newId }, eventId, lotId, 2)
          if (of.given) await chargeGiven(client, newId, givenId, lotId, 1)
          return newId
        })
      for (const of of [{}, { dispensed: true }, { given: true }]) {
        const refused = await refusalOf(correct(of))
        expect(ruleOf(refused), JSON.stringify(of)).toBe('vetora.incomplete_void')
        expect(missingRowOf(refused)).toBe('invoice_line')
      }
      await correct({ dispensed: true, given: true })

      // Not on a second live invoice too, another visit's here.
      const elsewhere = await visited()
      const twice = [
        [() => as((client) => insertCharge(client, elsewhere, eventId, lotId, 2)), 'vetora.incomplete_dispense'],
        [
          () => as((client) => chargeGiven(client, elsewhere.invoiceId, givenId, lotId, 1)),
          'vetora.incomplete_administration',
        ],
      ] as const
      for (const [charge, rule] of twice) expect(ruleOf(await refusalOf(charge()))).toBe(rule)
    })

    it('it moves stock once and is charged once', async () => {
      const visit = await visited()
      const lotId = await lotOf()
      const { id } = await give(visit, lotId, 1)
      const twice = { code: UNIQUE_VIOLATION }
      expect(await refusalOf(as((client) => moveGiven(client, id, lotId, -1)))).toMatchObject(twice)
      expect(await refusalOf(as((client) => chargeGiven(client, visit.invoiceId, id, lotId, 1)))).toMatchObject(twice)
    })

    it('what was given names a lot and a quantity; what was refused or missed neither, and has no movement and no line', async () => {
      const visit = await visited()
      const lotId = await lotOf()
      const checked = { code: CHECK_VIOLATION }
      const insert = (lot: string | null, quantity: number | null, given: Given = {}) =>
        as((client) => insertGiven(client, visit.visitId, lot, quantity, given))
      expect(await refusalOf(insert(lotId, null))).toMatchObject(checked)
      expect(ruleOf(await refusalOf(insert(null, 1)))).toBe('vetora.lot_not_usable')
      expect(await refusalOf(insert(lotId, 1, { status: 'refused' }))).toMatchObject(checked)
      expect(await refusalOf(insert(lotId, 0))).toMatchObject(checked)
      expect(await refusalOf(insert(lotId, 1, { dose: 0 }))).toMatchObject(checked)
      expect(await refusalOf(insert(null, null, { status: 'forgotten' }))).toMatchObject(checked)
      await insert(null, null, { status: 'refused', dose: null })
      for (const [missing, write] of [
        ['stock_movement', (client: pg.Client, id: string) => moveGiven(client, id, lotId, -1)],
        ['invoice_line', (client: pg.Client, id: string) => chargeGiven(client, visit.invoiceId, id, lotId, 1)],
      ] as const) {
        const refused = await refusalOf(
          as(async (client) =>
            write(client, await insertGiven(client, visit.visitId, null, null, { status: 'refused', dose: null })),
          ),
        )
        expect(ruleOf(refused), missing).toBe('vetora.incomplete_administration')
        expect(missingRowOf(refused)).toBe(missing)
      }
    })

    /** A reading of the visit's patient. */
    const observed = (client: pg.Client, visit: Prescribed, value: number, kind = 'weight', unit = 'kg') =>
      insertedId(
        client,
        `insert into ${schema}.clinical_observation (location_id, patient_id, encounter_id, kind, value, unit, measured_by)
         select $1, patient_id, id, $3, $4, $5, $6 from ${schema}.encounter where id = $2`,
        [here.locationId, visit.visitId, kind, value, unit, vet],
      )
    /** The calculation of a dose, of a line or of something given. */
    const calculate = (
      client: pg.Client,
      of: { line?: string; given?: string },
      observationId: string,
      weightKg: number,
    ) =>
      insertedId(
        client,
        `insert into ${schema}.dose_calculation
           (prescription_line_id, administration_id, weight_observation_id, weight_kg, species_id, concentration,
            concentration_unit, dose_per_kg, dose_unit, result_amount, result_unit, calculated_by)
         select $1, $2, $3, $4, id, 0.5, 'mg', 0.05, 'mg', 0.42, 'ml', $5 from ${schema}.species where code = 'dog'`,
        [of.line ?? null, of.given ?? null, observationId, weightKg, vet],
      )

    it('RX-5, PT-2 (#47): its dose keeps the patient’s weight it was worked out from, whatever is weighed later', async () => {
      const visit = await visited()
      const lotId = await lotOf()
      const id = await as(async (client) => {
        const weight = await observed(client, visit, 4.2)
        const given = await giveWith(client, visit, lotId, 1)
        return calculate(client, { given: given.id }, weight, 4.2)
      })
      await as((client) => observed(client, visit, 3.9))
      const { rows } = await migrator.query(
        `select weight_kg::float8 as kg from ${schema}.dose_calculation where id = $1`,
        [id],
      )
      expect(rows).toEqual([{ kg: 4.2 }])
    })

    it('RX-5 (#47): a calculation of both a line and something given, or of neither, is refused; so is one on another weight, a second one, and one written after', async () => {
      const visit = await visited()
      const lotId = await lotOf()
      const weight = await as((client) => observed(client, visit, 4.2))
      const checked = { code: CHECK_VIOLATION }
      const calculated = (of: (given: string) => { line?: string; given?: string }, observation = weight, kg = 4.2) =>
        refusalOf(
          as(async (client) => {
            const { id } = await giveWith(client, visit, lotId, 1)
            return calculate(client, of(id), observation, kg)
          }),
        )
      expect(await calculated((given) => ({ line: visit.lineId, given }))).toMatchObject(checked)
      expect(await calculated(() => ({}))).toMatchObject(checked)

      const strangers = await visited()
      const another = await as((client) => observed(client, strangers, 4.2))
      const temperature = await as((client) => observed(client, visit, 38.5, 'temperature', '°C'))
      for (const [observation, kg] of [
        [another, 4.2],
        [temperature, 38.5],
        [weight, 4.3],
      ] as const) {
        expect(ruleOf(await calculated((given) => ({ given }), observation, kg))).toBe('vetora.wrong_dose_weight')
      }

      const given = await give(visit, lotId, 1)
      expect(ruleOf(await refusalOf(as((client) => calculate(client, { given: given.id }, weight, 4.2))))).toBe(
        'vetora.frozen_record',
      )
      const twice = as(async (client) => {
        const { id } = await giveWith(client, visit, lotId, 1)
        await calculate(client, { given: id }, weight, 4.2)
        await calculate(client, { given: id }, weight, 4.2)
      })
      expect(await refusalOf(twice)).toMatchObject({ code: UNIQUE_VIOLATION })
    })

    it('it is never changed: append only, neither in the future nor too far back', async () => {
      const visit = await visited()
      const lotId = await lotOf()
      const { id } = await give(visit, lotId, 1)
      for (const statement of [
        `update ${schema}.administration set quantity = 2 where id = $1`,
        `delete from ${schema}.administration where id = $1`,
      ]) {
        expect(await refusalOf(run(statement, [id]))).toMatchObject(PERMISSION_DENIED)
      }
      const at = (when: string) => refusalOf(give(visit, lotId, 1, { when }))
      expect(await at("now() + interval '1 hour'")).toMatchObject({ code: CHECK_VIOLATION })
      expect(ruleOf(await at("now() - interval '2 days'"))).toBe('vetora.backdated_too_far')
    })
  })

  describe('the controlled drug register (#55, ADR 0011)', () => {
    let ketamine: string
    beforeAll(async () => {
      ketamine = await as((client) => newProduct(client, 'Ketamine', true))
    })

    type Entry = { no: number; kind: string; delta: number; balance: number; visit: string | null; signed: string }
    const register = async (product: string, locationId = here.locationId): Promise<Entry[]> =>
      (
        await migrator.query<Entry>(
          `select entry_no::int as no, kind, quantity_delta::float8 as delta, balance_after::float8 as balance,
                  encounter_id as visit, signed_by as signed
           from ${schema}.controlled_drug_entry where product_id = $1 and location_id = $2 order by entry_no`,
          [product, locationId],
        )
      ).rows

    /** A dispense of a line as the handler writes it; `quantity` tablets of `product`. */
    async function handOver(client: pg.Client, line: Prescribed, lotId: string, quantity: number, product = ketamine) {
      const eventId = await insertDispense(client, line, lotId, quantity)
      await insertMovement(client, eventId, lotId, -quantity)
      await insertCharge(client, line, eventId, lotId, quantity, product)
    }
    /** Half of `quantity` given at the visit, the whole of it taken. */
    async function giveAt(client: pg.Client, visit: Prescribed, lotId: string, quantity: number, product: string) {
      const id = await insertedId(
        client,
        `insert into ${schema}.administration
           (location_id, encounter_id, product_id, lot_id, quantity, dose_amount, route, status, performed_by)
         values ($1, $2, $3, $4, $5, $5::numeric / 2, 'intravenous', 'given', $6)`,
        [here.locationId, visit.visitId, product, lotId, quantity, vet],
      )
      await client.query(
        `insert into ${schema}.stock_movement (location_id, lot_id, quantity_delta, kind, administration_id)
         values ($1, $2, $3, 'administration', $4)`,
        [here.locationId, lotId, -quantity, id],
      )
      await client.query(
        `insert into ${schema}.invoice_line
           (invoice_id, kind, product_id, lot_id, administration_id, description_en, quantity, unit_price_minor, total_minor, sort)
         values ($1, 'administration', $2, $3, $4, 'Ketamine', $5::numeric, 50, $5::numeric * 50, 2)`,
        [visit.invoiceId, product, lotId, id, quantity],
      )
    }

    /** A new lot of `product` with `quantity` taken in by a goods receipt. */
    async function received(client: pg.Client, product: string, quantity: number): Promise<string> {
      const receiptId = await insertedId(
        client,
        `insert into ${schema}.goods_receipt (location_id, received_at, received_by) values ($1, now(), $2)`,
        [here.locationId, vet],
      )
      const lotId = await insertedId(
        client,
        `insert into ${schema}.lot (product_id, lot_number, expiry_on, received_at, stock_location_id)
         values ($1, 'KET-1', $2, now(), $3)`,
        [product, dateIn(30), here.storeId],
      )
      await client.query(
        `with line as (
           insert into ${schema}.goods_receipt_line (goods_receipt_id, product_id, lot_id, quantity)
           values ($1, $2, $3, $5) returning id, lot_id, quantity
         )
         insert into ${schema}.stock_movement (location_id, lot_id, quantity_delta, kind, goods_receipt_line_id)
         select $4, lot_id, quantity, 'receipt', id from line`,
        [receiptId, product, lotId, here.locationId, quantity],
      )
      return lotId
    }

    it('RX-4, RX-2: each movement of a controlled product is an entry with the next number and the balance of all its lots, a dispense and an administration with their visit, signed by who acted; another product has none', async () => {
      const [one, two] = [await lotOf({ product: ketamine, onHand: 10 }), await lotOf({ product: ketamine, onHand: 5 })]
      const line = await prescribed({ product: ketamine, quantity: 4 })
      await as((client) => handOver(client, line, one, 4))
      await as((client) => giveAt(client, line, two, 1, ketamine))
      expect(await register(ketamine)).toEqual([
        { no: 1, kind: 'adjustment', delta: 10, balance: 10, visit: null, signed: vet },
        { no: 2, kind: 'adjustment', delta: 5, balance: 15, visit: null, signed: vet },
        { no: 3, kind: 'dispense', delta: -4, balance: 11, visit: line.visitId, signed: vet },
        { no: 4, kind: 'administration', delta: -1, balance: 10, visit: line.visitId, signed: vet },
      ])
      const plain = await prescribed()
      await dispense(plain, await lotOf(), 1)
      expect(await register(productId)).toEqual([])
    })

    it('RX-4: another location of the clinic has a register of its own', async () => {
      const drug = await as((client) => newProduct(client, 'Butorphanol', true))
      await lotOf({ product: drug, onHand: 3 })
      await lotOf({
        product: drug,
        onHand: 7,
        stockLocationId: elsewhere.storeId,
        locationId: elsewhere.locationId,
      })
      expect(await register(drug)).toMatchObject([{ no: 1, balance: 3 }])
      expect(await register(drug, elsewhere.locationId)).toMatchObject([{ no: 1, balance: 7 }])
    })

    it('RX-4: no request writes an entry, and nobody at all changes or deletes one', async () => {
      await lotOf({ product: ketamine, onHand: 1 })
      const entries = await register(ketamine)
      for (const statement of [
        `insert into ${schema}.controlled_drug_entry select * from ${schema}.controlled_drug_entry limit 1`,
        `update ${schema}.controlled_drug_entry set balance_after = 0`,
        `delete from ${schema}.controlled_drug_entry`,
      ]) {
        expect(await refusalOf(run(statement))).toMatchObject(PERMISSION_DENIED)
      }
      for (const statement of [
        `update ${schema}.controlled_drug_entry set balance_after = 0`,
        `delete from ${schema}.controlled_drug_entry`,
      ]) {
        expect(ruleOf(await refusalOf(migrator.query(statement)))).toBe('vetora.frozen_record')
      }
      expect(await register(ketamine)).toEqual(entries)
    })

    it('RX-4: of two movements at once from two lots the second is numbered after the first; a refused one leaves no gap', async () => {
      const drug = await as((client) => newProduct(client, 'Midazolam', true))
      const [one, two] = [await lotOf({ product: drug, onHand: 5 }), await lotOf({ product: drug, onHand: 5 })]
      const [first, second] = [await prescribed({ product: drug }), await prescribed({ product: drug })]
      // The second goes through once the first commits: it waited for the register, not for the lot.
      const refused = await beside(
        (client) => handOver(client, first, one, 2, drug),
        () => as((client) => handOver(client, second, two, 1, drug)),
      )
      expect(refused).toBeUndefined()
      expect(ruleOf(await refusalOf(as((client) => handOver(client, first, one, 9, drug))))).toBe(
        'vetora.stock_below_zero',
      )
      await as((client) => handOver(client, second, two, 1, drug))
      expect((await register(drug)).map(({ no, delta, balance }) => [no, delta, balance])).toEqual([
        [1, 5, 5],
        [2, 5, 10],
        [3, -2, 8],
        [4, -1, 7],
        [5, -1, 6],
      ])
    })

    it('RX-4: whether a product is controlled is fixed once a lot or a prescription names it, and its lots are fixed from their receipt', async () => {
      const [plain, unused] = await as(async (client) => [
        await newProduct(client, 'Plain'),
        await newProduct(client, 'Not used yet'),
      ])
      await lotOf({ product: plain as string, onHand: 0 })
      const control = (id: string, controlled: boolean) =>
        run(`update ${schema}.product set is_controlled = $2 where id = $1`, [id, controlled])
      expect(ruleOf(await refusalOf(control(plain as string, true)))).toBe('vetora.frozen_record')
      expect(ruleOf(await refusalOf(control(ketamine, false)))).toBe('vetora.frozen_record')
      await control(unused as string, true)

      const lotId = await as((client) => received(client, unused as string, 6))
      expect(await register(unused as string)).toMatchObject([{ no: 1, kind: 'receipt', delta: 6, visit: null }])
      expect(ruleOf(await refusalOf(run(`update ${schema}.lot set lot_number = 'KET-2' where id = $1`, [lotId])))).toBe(
        'vetora.frozen_record',
      )
    })

    it('RX-4: a batch that holds something cannot become a controlled product, though it was only received', async () => {
      const [plain, drug] = await as(async (client) => [
        await newProduct(client, 'Mistaken'),
        await newProduct(client, 'Diazepam', true),
      ])
      const name = (lotId: string, product: string | undefined) =>
        run(`update ${schema}.lot set product_id = $2 where id = $1`, [lotId, product])
      const held = await as((client) => received(client, plain as string, 6))
      expect(ruleOf(await refusalOf(name(held, drug)))).toBe('vetora.frozen_record')
      await name(held, productId)
      await name(await lotOf({ product: plain as string, onHand: 0 }), drug)
    })
  })
})
