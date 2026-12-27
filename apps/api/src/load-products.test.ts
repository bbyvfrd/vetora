import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from './platform/db/migrator.js'
import {
  connectTestClient,
  databaseTestsEnabled,
  escapeIdentifier as ident,
  provisionTestPractice,
  resetTestDatabase,
  type TestClient,
  type TestDatabaseUrls,
  type TestPractice,
  testDatabaseUrls,
} from './platform/db/test-support.js'
import { commandEnv, runCommand, withJsonFile } from './test-support.js'

/**
 * `load-products` (#42; spec #41, "Commands", stories 1 to 7) through the shipped entry point, as `kamal app exec`
 * runs it: a rerun of one file leaves one row per product and per species dose, a changed price or dose updates its
 * row, and a file with one entry refused writes nothing. Each run is a Node start through tsx, hence the timeouts
 * (staff-commands.test.ts says why).
 */
describe.skipIf(!databaseTestsEnabled())('load-products (spec #41, Commands; #42)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: TestPractice
  let schema: string

  const meloxicam = {
    names: { az: 'Meloksikam 0,5 mq/ml', ru: 'Мелоксикам 0,5 мг/мл', en: 'Meloxicam 0.5 mg/ml' },
    kind: 'drug',
    stockUnit: 'ml',
    packSize: 10,
    strength: '0.5 mg/ml',
    concentration: { amount: 0.5, unit: 'mg' },
    isControlled: false,
    requiresPrescription: true,
    priceMinor: 120,
    minStock: 20,
    currency: 'AZN',
    doses: [
      { species: 'dog', route: 'oral', defaultPerKg: 0.1, maxPerKg: 0.2, unit: 'mg' },
      { species: 'cat', defaultPerKg: 0.05, unit: 'mg' },
    ],
  }
  const syringe = {
    names: { ru: 'Шприц 2 мл', en: 'Syringe 2 ml' },
    kind: 'consumable',
    stockUnit: 'piece',
    isControlled: false,
    requiresPrescription: false,
    priceMinor: 30,
    currency: 'AZN',
  }

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'load-products.test')
    practice = await provisionTestPractice(urls)
    schema = ident(practice.schema)
  }, 30_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  const load = (content: unknown, practiceCode = practice.slug) =>
    withJsonFile(content, (file) =>
      runCommand('load-products', ['--practice', practiceCode, '--file', file], commandEnv(urls)),
    )

  const products = async () =>
    (
      await migrator.query(
        `select name_en, kind, stock_unit, pack_size::text, strength, concentration::text, concentration_unit,
                is_controlled, requires_prescription, current_price_minor, min_stock::text, version
         from ${schema}.product order by name_en`,
      )
    ).rows

  const doses = async () =>
    (
      await migrator.query(
        `select s.code, d.route, d.default_dose_per_kg::text as usual, d.max_dose_per_kg::text as max, d.dose_unit,
                d.version
         from ${schema}.product_species_dose d join ${schema}.species s on s.id = d.species_id order by s.code desc`,
      )
    ).rows

  it('run twice on one file leaves one row per product and per species dose; a changed price or dose updates its row alone', async () => {
    const first = await load([meloxicam, syringe])
    expect(first.code, first.stdout).toBe(0)
    expect(first.lines.at(-1)).toMatchObject({ msg: 'products loaded', added: 2, updated: 0, unchanged: 0 })
    const again = await load([meloxicam, syringe])
    expect(again.lines.at(-1)).toMatchObject({ added: 0, updated: 0, unchanged: 2 })
    const drug = {
      name_en: 'Meloxicam 0.5 mg/ml',
      kind: 'drug',
      stock_unit: 'ml',
      pack_size: '10',
      strength: '0.5 mg/ml',
      concentration: '0.5',
      concentration_unit: 'mg',
      is_controlled: false,
      requires_prescription: true,
      current_price_minor: '120',
      min_stock: '20',
      version: 1,
    }
    const consumable = {
      name_en: 'Syringe 2 ml',
      kind: 'consumable',
      stock_unit: 'piece',
      pack_size: null,
      strength: null,
      concentration: null,
      concentration_unit: null,
      is_controlled: false,
      requires_prescription: false,
      current_price_minor: '30',
      min_stock: null,
      version: 1,
    }
    const dog = { code: 'dog', route: 'oral', usual: '0.1', max: '0.2', dose_unit: 'mg', version: 1 }
    const cat = { code: 'cat', route: null, usual: '0.05', max: null, dose_unit: 'mg', version: 1 }
    expect(await products()).toEqual([drug, consumable])
    expect(await doses()).toEqual([dog, cat])

    const price = await load([{ ...meloxicam, priceMinor: 150 }, syringe])
    expect(price.lines.at(-1)).toMatchObject({ added: 0, updated: 1, unchanged: 1 })
    expect(await products()).toEqual([{ ...drug, current_price_minor: '150', version: 2 }, consumable])

    // Found by its name in one language; the names the file leaves out stay, and so does the minimum.
    const dose = await load([
      {
        ...meloxicam,
        names: { ru: 'мелоксикам 0,5 мг/мл' },
        minStock: undefined,
        priceMinor: 150,
        doses: [meloxicam.doses[0], { species: 'cat', defaultPerKg: 0.06, unit: 'mg' }],
      },
    ])
    expect(dose.lines.at(-1)).toMatchObject({ added: 0, updated: 1, unchanged: 0 })
    expect(await doses()).toEqual([dog, { ...cat, usual: '0.06', version: 2 }])
    expect(await products()).toMatchObject([{ min_stock: '20' }, { min_stock: null }])
    expect(await products()).toMatchObject([{ name_en: drug.name_en }, consumable])

    const sources = await migrator.query(
      `select distinct source from ${schema}.audit_event where table_name in ('product', 'product_species_dose')`,
    )
    expect(sources.rows).toEqual([{ source: 'migration:load-products' }])
  }, 30_000)

  it('an entry with no name, an entry matching two products, one named twice and an unknown species are each refused by entry, and nothing of the file is written', async () => {
    const loaded = await load([meloxicam, syringe])
    expect(loaded.code).toBe(0)
    const before = [await products(), await doses()]
    const added = { ...syringe, names: { en: 'Catheter' } }

    const refused = async (entry: unknown) => {
      // A good entry comes first: it must not land either.
      const run = await load([added, entry])
      expect(run.code, JSON.stringify(entry)).toBe(1)
      expect([await products(), await doses()], JSON.stringify(entry)).toEqual(before)
      return run.lines.at(-1)
    }

    expect(await refused({ ...syringe, names: {} })).toMatchObject({ invalid: [{ path: '1.names' }] })
    expect(await refused({ ...syringe, names: { ru: 'Мелоксикам 0,5 мг/мл', en: 'Syringe 2 ml' } })).toMatchObject({
      entry: 1,
    })
    expect(await refused({ ...syringe, names: { en: 'catheter' } })).toMatchObject({ entry: 1 })
    expect(await refused({ ...syringe, doses: [{ species: 'dragon', defaultPerKg: 1, unit: 'mg' }] })).toMatchObject({
      entry: 1,
      msg: expect.stringContaining('species'),
    })
  }, 60_000)

  it('two entries that are one product on the list are refused, though their names differ from each other', async () => {
    await load([meloxicam])
    const before = await products()
    const run = await load([
      { ...meloxicam, names: { ru: meloxicam.names.ru }, priceMinor: 1 },
      { ...meloxicam, names: { en: meloxicam.names.en }, priceMinor: 2 },
    ])
    expect(run.code).toBe(1)
    expect(run.lines.at(-1)).toMatchObject({ entry: 1 })
    expect(await products()).toEqual(before)
  }, 30_000)

  it('a product with stock keeps its stock unit and whether it is controlled: a file counting it in another is refused by entry, and nothing of it is written', async () => {
    await load([meloxicam])
    await migrator.query("select set_config('app.migration', 'load-products.test', false)")
    await migrator.query(
      `insert into ${schema}.lot (product_id, lot_number, expiry_on, received_at, stock_location_id)
       select p.id, 'A1', '2027-05-31', now(), s.id from ${schema}.product p, ${schema}.stock_location s
       where p.name_en = $1`,
      [meloxicam.names.en],
    )
    const before = await products()
    const run = await load([
      { ...syringe, names: { en: 'Needle' } },
      { ...meloxicam, stockUnit: 'gram' },
    ])
    expect(run.code).toBe(1)
    expect(run.lines.at(-1)).toMatchObject({ entry: 1, msg: expect.stringContaining('stock unit') })
    expect(await products()).toEqual(before)

    const controlled = await load([{ ...meloxicam, isControlled: true, requiresPrescription: true }])
    expect(controlled.code).toBe(1)
    expect(controlled.lines.at(-1)).toMatchObject({ entry: 0, msg: expect.stringContaining('controlled') })
    expect(await products()).toEqual(before)
  }, 30_000)

  it('RX-4: a controlled product is loaded like any other (#55), and needs a prescription', async () => {
    const ketamine = { ...meloxicam, names: { en: 'Ketamine' }, isControlled: true, requiresPrescription: true }
    expect((await load([ketamine])).code).toBe(0)
    expect((await products()).find((item) => item.name_en === 'Ketamine')).toMatchObject({ is_controlled: true })
  }, 30_000)

  it('refuses a file that is not a list of products, a misspelt field, an unknown practice and missing arguments, exit 1, writing nothing', async () => {
    const before = await products()
    const files = [
      'not json',
      [],
      [{ ...syringe, priceMinor: 25.5 }],
      [{ ...syringe, currency: 'USD' }],
      [{ ...syringe, stockUnit: 'box' }],
      [{ ...meloxicam, isControlled: true, requiresPrescription: false }],
      [{ ...meloxicam, concentration: { amount: 0.5 } }],
      [{ ...meloxicam, doses: [{ species: 'dog', defaultPerKg: 0.2, maxPerKg: 0.1, unit: 'mg' }] }],
      [{ ...meloxicam, doses: [meloxicam.doses[0], meloxicam.doses[0]] }],
      [{ ...meloxicam, doses: [{ species: 'dog', defaultPerKg: 0.1, maximumPerKg: 0.2, unit: 'mg' }] }],
    ]
    const runs = await Promise.all(files.map((content) => load(content)))
    for (const [index, run] of runs.entries()) expect(run.code, JSON.stringify(files[index])).toBe(1)
    expect((await load([syringe], 'no-such-practice')).code).toBe(1)
    const missing = await runCommand('load-products', ['--practice', practice.slug], commandEnv(urls))
    expect(missing.code).toBe(1)
    expect(await products()).toEqual(before)
  }, 60_000)
})
