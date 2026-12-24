import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate as applyMigrations } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { missingRowOf, ruleOf } from './errors.js'
import { migrate, PRACTICE_MIGRATIONS_FOLDER } from './migrator.js'
import { MIGRATIONS_TABLE } from './table-classes.js'
import {
  asPractice,
  beginAsPractice,
  databaseTestsEnabled,
  dropTestPractice,
  PERMISSION_DENIED,
  practiceSet,
  provisionTestPractice,
  refusalOf,
  resetTestDatabase,
  type TestDatabaseUrls,
  type TestPractice,
  testDatabaseUrls,
} from './test-support.js'

/**
 * Products and stock (#42; spec #41, "What the database refuses, whatever the code does"; spec 0002, "Data model
 * sketch": `product`, `product_species_dose`, `stock_location`, `lot`, `stock_movement`, `goods_receipt`,
 * `goods_receipt_line`), seam 1: what the database itself guarantees, through the practice role as a request writes,
 * whatever the code does. The commands' side is src/load-products.test.ts and src/receive-stock.test.ts.
 */

const CHECK_VIOLATION = '23514'
const UNIQUE_VIOLATION = '23505'

/** The migration that brought these tables: a practice from before it has none of them. */
const STOCK_MIGRATION = practiceSet().find((name) => name.endsWith('_products_and_stock')) as string

describe.skipIf(!databaseTestsEnabled())('products, lots and stock movements (#42, seam 1)', () => {
  let urls: TestDatabaseUrls
  let migrator: pg.Client
  /** vetora_app on vetora_test: what a request sees. */
  let app: pg.Client
  let practice: TestPractice
  let schema: string
  let locationId: string
  let storeId: string

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = new pg.Client({ connectionString: urls.migrator, application_name: 'inventory.test' })
    await migrator.connect()
    await migrator.query("select set_config('app.migration', 'inventory.test', false)")
    app = new pg.Client({ connectionString: urls.app, application_name: 'inventory.test app' })
    await app.connect()
    practice = await provisionTestPractice(urls)
    schema = pg.escapeIdentifier(practice.schema)
    const store = await migrator.query<{ id: string; location_id: string }>(
      `select id, location_id from ${schema}.stock_location`,
    )
    storeId = store.rows[0]?.id as string
    locationId = store.rows[0]?.location_id as string
  }, 30_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
    await app?.end()
  })

  /** One request transaction as the practice's manager. */
  const asManager = <T>(run: (client: pg.Client) => Promise<T>) => asPractice(app, practice, run)

  /** The id an insert returned. */
  const idOf = (result: pg.QueryResult<{ id: string }>) => result.rows[0]?.id as string

  /** A product counted in millilitres; its id. */
  const newProduct = () =>
    asManager(async (client) =>
      idOf(
        await client.query(
          `insert into ${schema}.product
             (kind, name_en, stock_unit, concentration, concentration_unit, is_controlled, requires_prescription,
              current_price_minor)
           values ('drug', 'Meloxicam', 'ml', 0.5, 'mg', false, true, 120) returning id`,
        ),
      ),
    )

  /** A lot of a new product in the Store, empty until something moves it; its id. */
  const newLot = async (stockLocation = storeId) => {
    const productId = await newProduct()
    return asManager(async (client) =>
      idOf(
        await client.query(
          `insert into ${schema}.lot (product_id, lot_number, expiry_on, received_at, stock_location_id)
           values ($1, 'A1', '2027-05-31', now(), $2) returning id`,
          [productId, stockLocation],
        ),
      ),
    )
  }

  /** A movement as a handler writes it: an adjustment, which needs no companion row, unless told otherwise. */
  const move = (client: pg.Client, lotId: string, delta: string, { kind = 'adjustment', at = locationId } = {}) =>
    client.query(
      `insert into ${schema}.stock_movement (location_id, lot_id, quantity_delta, kind) values ($1, $2, $3, $4)`,
      [at, lotId, delta, kind],
    )

  /** A delivery's receipt and one line of `lotId`, then what `rest` adds; the line's id. */
  const receive = (
    lotId: string,
    quantity: string,
    rest: (client: pg.Client, lineId: string) => Promise<unknown> = (client, lineId) =>
      receiptMovement(client, lineId, lotId, quantity),
  ) =>
    asManager(async (client) => {
      const receiptId = idOf(
        await client.query(
          `insert into ${schema}.goods_receipt (location_id, received_at, received_by) values ($1, now(), $2) returning id`,
          [locationId, practice.managerId],
        ),
      )
      const lineId = idOf(
        await client.query(
          `insert into ${schema}.goods_receipt_line (goods_receipt_id, product_id, lot_id, quantity)
           select $1, product_id, id, $3 from ${schema}.lot where id = $2 returning id`,
          [receiptId, lotId, quantity],
        ),
      )
      await rest(client, lineId)
      return lineId
    })

  const receiptMovement = (client: pg.Client, lineId: string, lotId: string, quantity: string) =>
    client.query(
      `insert into ${schema}.stock_movement (location_id, lot_id, quantity_delta, kind, goods_receipt_line_id)
       values ($1, $2, $3, 'receipt', $4)`,
      [locationId, lotId, quantity, lineId],
    )

  const balanceOf = async (lotId: string) =>
    (
      await migrator.query<{ quantity: string }>(
        `select quantity_on_hand::text as quantity from ${schema}.lot where id = $1`,
        [lotId],
      )
    ).rows[0]?.quantity

  it("a new practice has one Store per location, named in the practice's default language and written as its manager; a rerun adds none, and writes one a run left out", async () => {
    const names: Record<string, string> = { az: 'Anbar', ru: 'Склад', en: 'Store' }
    for (const language of ['az', 'ru', 'en'] as const) {
      const fresh = await provisionTestPractice(urls, { languages: [language] })
      try {
        const stores = () =>
          migrator.query(
            `select l.name as location, s.name, s.kind, s.active, s.created_by
             from ${pg.escapeIdentifier(fresh.schema)}.stock_location s
             join ${pg.escapeIdentifier(fresh.schema)}.location l on l.id = s.location_id order by l.name`,
          )
        const store = { name: names[language], kind: 'store', active: true, created_by: fresh.managerId }
        expect((await stores()).rows).toEqual([{ location: 'Main', ...store }])

        // The rerun names another language: the practice's own is the one that counts.
        const rerun = () => provisionTestPractice(urls, { slug: fresh.slug, languages: ['en', 'ru'] })
        await rerun()
        expect((await stores()).rows).toEqual([{ location: 'Main', ...store }])
        await migrator.query(`delete from ${pg.escapeIdentifier(fresh.schema)}.stock_location`)
        await rerun()
        expect((await stores()).rows).toEqual([{ location: 'Main', ...store }])
      } finally {
        await fresh.drop()
      }
    }
  }, 30_000)

  it('a practice from before this migration gets one Store per location from it, in its default language, audited as the migration', async () => {
    // The practice as it was: registered, its schema at the set before this migration, with two locations.
    const before = mkdtempSync(join(tmpdir(), 'vetora-before-stock-'))
    const registered = await migrator.query<{ id: string; schema_name: string; role_name: string }>(
      `insert into control.practice (id, slug, name, schema_name, role_name)
       select id, 'before-stock', 'Before', 'p_' || id, 'p_' || id || '_role' from (select uuidv7() as id) as issued
       returning id, schema_name, role_name`,
    )
    const old = registered.rows[0] as { id: string; schema_name: string; role_name: string }
    const oldSchema = pg.escapeIdentifier(old.schema_name)
    const client = new pg.Client({ connectionString: urls.migrator, application_name: 'inventory.test before' })
    await client.connect()
    try {
      for (const name of practiceSet().filter((migration) => migration < STOCK_MIGRATION)) {
        cpSync(join(PRACTICE_MIGRATIONS_FOLDER, name), join(before, name), { recursive: true })
      }
      await client.query("select set_config('app.migration', 'inventory.test', false)")
      await client.query(`create role ${pg.escapeIdentifier(old.role_name)} nologin`)
      await client.query(`create schema ${oldSchema} authorization vetora_migrator`)
      await client.query(`set search_path to ${oldSchema}, ext`)
      await applyMigrations(drizzle({ client }), {
        migrationsFolder: before,
        migrationsSchema: old.schema_name,
        migrationsTable: MIGRATIONS_TABLE,
      })
      await client.query(
        "insert into practice_settings (legal_name, display_name, default_language) values ('Before', 'Before', 'ru')",
      )
      await client.query("insert into location (name, is_default) values ('Main', true), ('Second', false)")

      expect(await migrate({ url: urls.migrator })).toMatchObject({ status: 'applied' })

      const stores = await migrator.query(
        `select l.name as location, s.name, s.kind, a.source, a.actor_id
         from ${oldSchema}.stock_location s join ${oldSchema}.location l on l.id = s.location_id
         join ${oldSchema}.audit_event a on a.table_name = 'stock_location' and a.row_id = s.id order by l.name`,
      )
      const store = { name: 'Склад', kind: 'store', source: `migration:${STOCK_MIGRATION}`, actor_id: null }
      expect(stores.rows).toEqual([
        { location: 'Main', ...store },
        { location: 'Second', ...store },
      ])
    } finally {
      await client.end()
      await dropTestPractice(urls, { practiceId: old.id, schema: old.schema_name, role: old.role_name })
      rmSync(before, { recursive: true, force: true })
    }
  }, 30_000)

  it("a movement changes its lot's balance by its delta, exactly, and the balance names who moved it (IN-1)", async () => {
    const lotId = await newLot()
    expect(await balanceOf(lotId)).toBe('0')
    await asManager((client) => move(client, lotId, '10'))
    await asManager((client) => move(client, lotId, '-0.1'))
    await asManager((client) => move(client, lotId, '-0.2'))
    expect(await balanceOf(lotId)).toBe('9.7')
    const audit = await migrator.query(
      `select actor_id, source, changed ->> 'quantity_on_hand' as quantity from ${schema}.audit_event
       where table_name = 'lot' and row_id = $1 and action = 'update' order by id desc limit 1`,
      [lotId],
    )
    expect(audit.rows).toEqual([{ actor_id: practice.managerId, source: 'request', quantity: '9.7' }])
  })

  it('RX-3: a movement that takes a lot below zero fails with vetora.stock_below_zero and leaves the balance and no movement; taking all of it is allowed', async () => {
    const lotId = await newLot()
    await asManager((client) => move(client, lotId, '5'))
    expect(ruleOf(await refusalOf(asManager((client) => move(client, lotId, '-5.01'))))).toBe('vetora.stock_below_zero')
    // The rule holds for the owner too.
    expect(ruleOf(await refusalOf(move(migrator, lotId, '-6')))).toBe('vetora.stock_below_zero')
    expect(await balanceOf(lotId)).toBe('5')
    const movements = await migrator.query(`select 1 from ${schema}.stock_movement where lot_id = $1`, [lotId])
    expect(movements.rowCount).toBe(1)

    await asManager((client) => move(client, lotId, '-5'))
    expect(await balanceOf(lotId)).toBe('0')
  })

  it('RX-3: of two movements at once that together exceed the balance, the second waits, one commits and the other fails with vetora.stock_below_zero', async () => {
    const lotId = await newLot()
    await asManager((client) => move(client, lotId, '10'))
    const other = new pg.Client({ connectionString: urls.app, application_name: 'inventory.test other' })
    await other.connect()
    try {
      await beginAsPractice(app, practice)
      await move(app, lotId, '-6')
      const otherPid = (await other.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid
      const second = refusalOf(asPractice(other, practice, (client) => move(client, lotId, '-6')))
      await expect
        .poll(
          async () =>
            (
              await migrator.query<{ blocked: number }>('select cardinality(pg_blocking_pids($1)) as blocked', [
                otherPid,
              ])
            ).rows[0]?.blocked,
          { timeout: 5_000 },
        )
        .toBe(1)
      await app.query('commit')

      expect(ruleOf(await second)).toBe('vetora.stock_below_zero')
      expect(await balanceOf(lotId)).toBe('4')
    } finally {
      await other.end()
    }
  })

  it("IN-5: a movement at a location that is not its lot's fails with vetora.stock_location_mismatch", async () => {
    const lotId = await newLot()
    const elsewhere = await asManager(async (client) =>
      idOf(await client.query(`insert into ${schema}.location (name) values ('Elsewhere') returning id`)),
    )
    const refused = await refusalOf(asManager((client) => move(client, lotId, '1', { at: elsewhere })))
    expect(ruleOf(refused)).toBe('vetora.stock_location_mismatch')
    expect(await balanceOf(lotId)).toBe('0')
  })

  it("the practice role writes a lot's balance neither at insert nor at update, and neither changes nor deletes a movement (RX-3, IN-6)", async () => {
    const lotId = await newLot()
    await asManager((client) => move(client, lotId, '3'))
    const productId = await newProduct()
    for (const statement of [
      `insert into ${schema}.lot (product_id, lot_number, expiry_on, received_at, stock_location_id, quantity_on_hand)
       values ('${productId}', 'B1', '2027-05-31', now(), '${storeId}', 100)`,
      `update ${schema}.lot set quantity_on_hand = 100 where id = '${lotId}'`,
      `update ${schema}.stock_movement set quantity_delta = 100 where lot_id = '${lotId}'`,
      `delete from ${schema}.stock_movement where lot_id = '${lotId}'`,
      `delete from ${schema}.lot where id = '${lotId}'`,
    ]) {
      expect(await refusalOf(asManager((client) => client.query(statement))), statement).toMatchObject(
        PERMISSION_DENIED,
      )
    }
    expect(await balanceOf(lotId)).toBe('3')
    // Every other column of the lot stays the clinic's to change.
    await asManager((client) => client.query(`update ${schema}.lot set status = 'quarantined' where id = $1`, [lotId]))
  })

  it("RX-1: a lot's number, expiry, product and stock location change while only receipts name it, and are frozen after any other movement", async () => {
    const lotId = await newLot()
    await receive(lotId, '10')
    const cabinet = await asManager(async (client) =>
      idOf(
        await client.query(
          `insert into ${schema}.stock_location (location_id, name, kind) values ($1, 'Cabinet', 'cabinet') returning id`,
          [locationId],
        ),
      ),
    )
    const changes = [
      `lot_number = 'A2'`,
      `expiry_on = '2028-01-31'`,
      `product_id = '${await newProduct()}'`,
      `stock_location_id = '${cabinet}'`,
    ]
    const change = (set: string) => `update ${schema}.lot set ${set} where id = '${lotId}'`
    for (const set of changes) {
      await asManager(async (client) => {
        await client.query('savepoint before')
        expect((await client.query(change(set))).rowCount, set).toBe(1)
        await client.query('rollback to savepoint before')
      })
    }

    await asManager((client) => move(client, lotId, '-1'))

    for (const set of changes) {
      expect(ruleOf(await refusalOf(asManager((client) => client.query(change(set))))), set).toBe(
        'vetora.frozen_record',
      )
      expect(ruleOf(await refusalOf(migrator.query(change(set)))), `${set}, the owner`).toBe('vetora.frozen_record')
    }
    // Quarantine and the balance still move.
    await asManager((client) => client.query(change(`status = 'quarantined'`)))
    await asManager((client) => move(client, lotId, '-1'))
    expect(await balanceOf(lotId)).toBe('8')
  })

  it('IN-3: a receipt line without exactly one movement, of its lot and quantity, cannot commit: vetora.incomplete_goods_receipt', async () => {
    const lotId = await newLot()
    const otherLot = await newLot()
    const nothing = async () => undefined
    for (const [name, rest] of Object.entries<(client: pg.Client, lineId: string) => Promise<unknown>>({
      none: nothing,
      'another quantity': (client, lineId) => receiptMovement(client, lineId, lotId, '9'),
      'another lot': (client, lineId) => receiptMovement(client, lineId, otherLot, '10'),
    })) {
      const refused = await refusalOf(receive(lotId, '10', rest))
      expect(ruleOf(refused), name).toBe('vetora.incomplete_goods_receipt')
      expect(missingRowOf(refused), name).toBe('stock_movement')
    }
    const twice = await refusalOf(
      receive(lotId, '10', async (client, lineId) => {
        await receiptMovement(client, lineId, lotId, '10')
        await receiptMovement(client, lineId, lotId, '10')
      }),
    )
    expect(twice).toMatchObject({ code: UNIQUE_VIOLATION })
    expect(await balanceOf(lotId)).toBe('0')

    await receive(lotId, '10')
    expect(await balanceOf(lotId)).toBe('10')
  })

  it("IN-3, IN-5: a receipt line of another product than its lot's, or on a receipt at another location than its movement's, cannot commit", async () => {
    const lotId = await newLot()
    const otherProduct = await newProduct()
    const elsewhere = await asManager(async (client) =>
      idOf(await client.query(`insert into ${schema}.location (name) values ('Another branch') returning id`)),
    )
    const deliver = ({ at, productId }: { at: string; productId: string | null }) =>
      refusalOf(
        asManager(async (client) => {
          const lineId = idOf(
            await client.query(
              `with receipt as (
                 insert into ${schema}.goods_receipt (location_id, received_at, received_by)
                 values ($1, now(), $2) returning id
               )
               insert into ${schema}.goods_receipt_line (goods_receipt_id, product_id, lot_id, quantity)
               select receipt.id, coalesce($3, lot.product_id), lot.id, 10 from receipt, ${schema}.lot
               where lot.id = $4 returning id`,
              [at, practice.managerId, productId, lotId],
            ),
          )
          await receiptMovement(client, lineId, lotId, '10')
        }),
      )
    expect(missingRowOf(await deliver({ at: locationId, productId: otherProduct }))).toBe('lot')
    expect(missingRowOf(await deliver({ at: elsewhere, productId: null }))).toBe('stock_movement')
    expect(await balanceOf(lotId)).toBe('0')
    expect(await deliver({ at: locationId, productId: null })).toBeUndefined()
  })

  it('a receipt movement names its receipt line, and no other kind does', async () => {
    const lotId = await newLot()
    const lineId = await receive(lotId, '1')
    const constraint = 'stock_movement_reference_check'
    const receipt = await refusalOf(asManager((client) => move(client, lotId, '1', { kind: 'receipt' })))
    expect(receipt).toMatchObject({ code: CHECK_VIOLATION, constraint })
    const adjustment = await refusalOf(
      asManager((client) =>
        client.query(
          `insert into ${schema}.stock_movement (location_id, lot_id, quantity_delta, kind, goods_receipt_line_id)
           values ($1, $2, 1, 'adjustment', $3)`,
          [locationId, lotId, lineId],
        ),
      ),
    )
    expect(adjustment).toMatchObject({ code: CHECK_VIOLATION, constraint })
  })

  it('one lot per product, number and stock location, one dose per product, species and route with no route counted as one, and one receipt per supplier and document', async () => {
    const lotId = await newLot()
    const series = await refusalOf(
      asManager((client) =>
        client.query(
          `insert into ${schema}.lot (product_id, lot_number, expiry_on, received_at, stock_location_id)
           select product_id, lot_number, '2030-01-01', now(), stock_location_id from ${schema}.lot where id = $1`,
          [lotId],
        ),
      ),
    )
    expect(series).toMatchObject({ code: UNIQUE_VIOLATION, constraint: 'lot_series_idx' })

    const productId = await newProduct()
    const dose = (route: string | null) =>
      asManager((client) =>
        client.query(
          `insert into ${schema}.product_species_dose (product_id, species_id, route, default_dose_per_kg, dose_unit)
           select $1, id, $2, 0.1, 'mg' from ${schema}.species where code = 'dog'`,
          [productId, route],
        ),
      )
    await dose('oral')
    await dose(null)
    for (const route of ['oral', null]) {
      expect(await refusalOf(dose(route)), String(route)).toMatchObject({
        code: UNIQUE_VIOLATION,
        constraint: 'product_species_dose_key',
      })
    }

    const document = (supplier: string, number: string) =>
      asManager((client) =>
        client.query(
          `insert into ${schema}.goods_receipt (location_id, supplier, document_number, received_at, received_by)
           values ($1, $2, $3, now(), $4)`,
          [locationId, supplier, number, practice.managerId],
        ),
      )
    await document('Vetpharm', 'INV-1')
    await document('Another', 'INV-1')
    expect(await refusalOf(document('VETPHARM', 'inv-1'))).toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: 'goods_receipt_document_idx',
    })
  })

  it('a controlled product needs a prescription, a concentration its unit, and a maximum dose is not below the usual one', async () => {
    const productWith = (columns: string, values: string) =>
      refusalOf(
        asManager((client) =>
          client.query(
            `insert into ${schema}.product (kind, name_en, stock_unit, current_price_minor, ${columns})
             values ('drug', 'X', 'ml', 1, ${values})`,
          ),
        ),
      )
    expect(await productWith('is_controlled, requires_prescription', 'true, false')).toMatchObject({
      constraint: 'product_controlled_check',
    })
    expect(await productWith('is_controlled, requires_prescription, concentration', 'false, false, 0.5')).toMatchObject(
      { constraint: 'product_concentration_unit_check' },
    )
    const productId = await newProduct()
    const tooLow = await refusalOf(
      asManager((client) =>
        client.query(
          `insert into ${schema}.product_species_dose
             (product_id, species_id, default_dose_per_kg, max_dose_per_kg, dose_unit)
           select $1, id, 0.2, 0.1, 'mg' from ${schema}.species where code = 'dog'`,
          [productId],
        ),
      ),
    )
    expect(tooLow).toMatchObject({ constraint: 'product_species_dose_max_check' })
  })

  it('IN-1: an insert on each of the seven tables is audited naming the actor, and refused without one', async () => {
    const lotId = await newLot()
    const lineId = await receive(lotId, '1')
    await asManager((client) =>
      client.query(
        `insert into ${schema}.product_species_dose (product_id, species_id, default_dose_per_kg, dose_unit)
         select l.product_id, s.id, 0.1, 'mg' from ${schema}.lot l, ${schema}.species s where l.id = $1 and s.code = 'cat'`,
        [lotId],
      ),
    )
    for (const [table, where] of [
      ['product', `id = (select product_id from ${schema}.lot where id = '${lotId}')`],
      ['product_species_dose', `product_id = (select product_id from ${schema}.lot where id = '${lotId}')`],
      ['stock_location', `id = '${storeId}'`],
      ['lot', `id = '${lotId}'`],
      ['goods_receipt', `id = (select goods_receipt_id from ${schema}.goods_receipt_line where id = '${lineId}')`],
      ['goods_receipt_line', `id = '${lineId}'`],
      ['stock_movement', `goods_receipt_line_id = '${lineId}'`],
    ]) {
      const audit = await migrator.query(
        `select actor_id from ${schema}.audit_event
         where table_name = $1 and action = 'insert' and row_id in (select id from ${schema}.${table} where ${where})`,
        [table],
      )
      expect(audit.rows, table).toEqual([{ actor_id: practice.managerId }])
    }
    const nobody = await refusalOf(asPractice(app, practice, (client) => move(client, lotId, '1'), { actor: null }))
    expect(ruleOf(nobody)).toBe('vetora.no_actor')
  })
})
