import type { Delivery, NewDelivery, ProductStock, StaffRole, Stock, StockPlaces } from '@vetora/contracts'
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
import { type ApiPractice, dateInBaku, type Login, provisionApiPractice, receiveLot } from '../test-support.js'

/** The stock of a branch through the API (spec #68; #69 what there is, #70 a delivery taken in), seam 2. */
describe.skipIf(!databaseTestsEnabled())('the stock (#69, #70, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  const logins = {} as Record<StaffRole, Login>
  const products = {} as Record<string, string>
  const branch = uuidv7()
  const schema = () => ident(practice.schema)

  const named = (en: string, more: { minStock?: number; isControlled?: boolean } = {}) => ({
    names: { en },
    kind: 'drug' as const,
    stockUnit: 'tablet' as const,
    isControlled: false,
    requiresPrescription: true,
    priceMinor: 300,
    currency: 'AZN' as const,
    doses: [],
    ...more,
  })

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'stock.test')
    await migrator.query("select set_config('app.migration', 'stock.test', false)")
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    for (const role of ['manager', 'veterinarian', 'assistant', 'receptionist', 'groomer'] as const) {
      logins[role] = await practice.addStaff(role, [role])
    }
    await loadProducts({
      migratorUrl: urls.migrator,
      practiceCode: practice.slug,
      products: [
        named('Amoxicillin', { minStock: 50 }),
        named('Meloxicam'),
        named('Ketamine', { isControlled: true }),
        named('Carprofen'),
        named('Retired'),
      ],
    })
    const { rows } = await migrator.query<{ id: string; name_en: string }>(
      `select id, name_en from ${schema()}.product`,
    )
    for (const { id, name_en } of rows) products[name_en] = id
    await migrator.query(`insert into ${schema()}.location (id, name) values ($1, 'Second branch')`, [branch])
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  const read = async <T>(path: string, location = practice.locationId, login = logins.receptionist): Promise<T> => {
    const response = await practice.request(login, `/stock${path}`, { location })
    expect(response.status).toBe(200)
    return (await response.json()) as T
  }
  const listed = async (name: string, location?: string) =>
    (await read<Stock>('', location)).products.find(({ id }) => id === products[name])
  const productOf = (name: string, location?: string) => read<ProductStock>(`/products/${products[name]}`, location)

  const store = async (here = true) =>
    (await read<StockPlaces>('/places')).places.find((place) => place.here === here)?.id as string
  const receive = (delivery: NewDelivery, { id = uuidv7(), login = logins.assistant } = {}) =>
    practice.request(login, `/stock/receipts/${id}`, { method: 'PUT', body: delivery })
  /** The fields a refused request names, with the code of each. */
  const refusedFields = async (response: Response) => {
    const { errors } = (await response.json()) as { errors: { path: (string | number)[]; code: string }[] }
    return [response.status, errors.map(({ path, code }) => [path.join('.'), code])]
  }
  const line = (name: string, more: Partial<NewDelivery['lines'][number]> = {}) => ({
    productId: products[name] as string,
    batchNumber: 'B-1',
    expiryOn: dateInBaku(400),
    quantity: 20,
    costTotalMinor: 1950,
    ...more,
  })

  it('#69: a product has what its usable batches at the branch hold, the expired apart, its batches and its movements, newest first', async () => {
    const late = await receiveLot(urls, practice, { product: 'Amoxicillin', expiresIn: 200, quantity: 30 })
    const soon = await receiveLot(urls, practice, { product: 'Amoxicillin', expiresIn: 0, quantity: 10 })
    const gone = await receiveLot(urls, practice, { product: 'Amoxicillin', expiresIn: -1, quantity: 7 })
    expect(await listed('Amoxicillin')).toMatchObject({
      minimum: 50,
      unit: 'tablet',
      onHand: { usable: 40, expired: 7, nearestExpiry: dateInBaku(0) },
    })
    expect(await listed('Meloxicam')).toMatchObject({
      minimum: null,
      onHand: { usable: 0, expired: 0, nearestExpiry: null },
    })
    expect(await listed('Amoxicillin', branch)).toMatchObject({ onHand: { usable: 0, expired: 0 } })

    const { batches, movements, more, today } = await productOf('Amoxicillin')
    expect(today).toBe(dateInBaku(0))
    expect(batches.map(({ number, onHand }) => [number, onHand])).toEqual([
      [gone.number, 7],
      [soon.number, 10],
      [late.number, 30],
    ])
    expect(more).toBe(false)
    expect(movements.map(({ batch }) => batch.number)).toEqual([gone.number, soon.number, late.number])
    expect(movements[0]).toMatchObject({
      kind: 'receipt',
      quantity: 7,
      by: { displayName: expect.any(String) },
      reason: null,
      delivery: { supplier: 'Vetfarm', documentNumber: gone.number },
    })
    expect((await productOf('Amoxicillin', branch)).batches).toEqual([])
  })

  it('#69: a product no longer in use is listed while some is left; a groomer reads none of it, and an unknown product is not there', async () => {
    await receiveLot(urls, practice, { product: 'Retired', quantity: 1 })
    await migrator.query(`update ${schema()}.product set active = false where name_en = 'Retired'`)
    expect(await listed('Retired')).toMatchObject({ active: false, onHand: { usable: 1 } })
    expect(await listed('Retired', branch)).toBeUndefined()
    const groomer = await practice.request(logins.groomer, '/stock')
    expect(groomer.status).toBe(403)
    const none = await practice.request(logins.manager, `/stock/products/${uuidv7()}`)
    expect(none.status).toBe(404)
  })

  it('#69: a movement says why it was made and by whom, and a delivery sent twice at once is one (IN-1)', async () => {
    const placeId = await store()
    const id = uuidv7()
    const delivery = {
      placeId,
      supplier: 'Vetfarm',
      documentNumber: 'TWICE',
      lines: [line('Carprofen'), line('Carprofen', { batchNumber: 'B-2', quantity: 12_000 })],
    }
    const both = await Promise.all([receive(delivery, { id }), receive(delivery, { id })])
    expect(both.map(({ status }) => status)).toEqual([200, 200])
    expect(await listed('Carprofen')).toMatchObject({ onHand: { usable: 12_020 } })

    // Set aside, a batch is neither counted nor topped up.
    await migrator.query(`update ${schema()}.lot set status = 'quarantined' where lot_number = 'B-2'`)
    expect(await listed('Carprofen')).toMatchObject({ onHand: { usable: 20 } })
    const more = await receive({
      ...delivery,
      documentNumber: 'NEXT',
      lines: [line('Carprofen', { batchNumber: 'B-2' })],
    })
    expect(await refusedFields(more)).toEqual([409, [['lines.0.batchNumber', 'quarantined']]])

    await migrator.query(
      `with who as (select set_config('app.actor_id', $1, false))
       insert into ${schema()}.stock_movement (location_id, lot_id, quantity_delta, kind, reason)
       select $2, l.id, -2, 'write_off', 'Broken in the box' from ${schema()}.lot l, who
       where l.lot_number = 'B-1' and l.product_id = $3`,
      [logins.veterinarian.userId, practice.locationId, products.Carprofen],
    )
    await migrator.query("select set_config('app.actor_id', '', false)")
    expect((await productOf('Carprofen')).movements[0]).toMatchObject({
      kind: 'write_off',
      quantity: -2,
      by: { displayName: 'Staff veterinarian' },
      reason: 'Broken in the box',
      delivery: null,
    })
  })

  it('#70: a delivery is in stock whole, tops up a batch that is there, and enters a controlled drug in its register; sent again it changes nothing', async () => {
    const placeId = await store()
    const id = uuidv7()
    const delivery = {
      placeId,
      supplier: 'Baku Vet Supply',
      documentNumber: 'INV-1',
      lines: [
        line('Meloxicam'),
        line('Ketamine', { quantity: 5.5, costTotalMinor: null }),
        line('Meloxicam', { quantity: 0.5 }),
      ],
    }
    const first = await receive(delivery, { id })
    expect([first.status, (await first.json()) as Delivery]).toEqual([200, { id, lines: 3 }])
    expect((await receive(delivery, { id })).status).toBe(200)
    expect(await listed('Meloxicam')).toMatchObject({ onHand: { usable: 20.5, nearestExpiry: dateInBaku(400) } })
    expect((await productOf('Meloxicam')).movements[0]?.by?.displayName).toBe('Staff assistant')

    const changed = await receive({ ...delivery, lines: [line('Meloxicam')] }, { id })
    expect(await refusedFields(changed)).toEqual([409, [['', 'taken']]])
    const next = await receive({ ...delivery, documentNumber: 'INV-2', lines: [line('Meloxicam')] })
    expect(next.status).toBe(200)
    expect((await productOf('Meloxicam')).batches).toMatchObject([{ number: 'B-1', onHand: 40.5 }])
    const { rows } = await migrator.query(
      `select e.quantity_delta::text, e.signed_by from ${schema()}.controlled_drug_entry e`,
    )
    expect(rows).toEqual([{ quantity_delta: '5.5', signed_by: logins.assistant.userId }])
  })

  it('#70: a document received before, and a line that cannot be, are named and nothing of the delivery is kept', async () => {
    await migrator.query(
      `insert into ${schema()}.stock_location (location_id, name, kind) values ($1, 'Second store', 'store')`,
      [branch],
    )
    const placeId = await store()
    const send = async (delivery: Partial<NewDelivery>) => {
      const answer = await receive({
        placeId,
        supplier: 'Vetfarm',
        documentNumber: uuidv7(),
        lines: [line('Meloxicam', { batchNumber: 'B-9' })],
        ...delivery,
      })
      return refusedFields(answer)
    }
    const twice = { supplier: 'baku vet supply', documentNumber: 'inv-1' }
    expect(await send(twice)).toEqual([409, [['documentNumber', 'already_received']]])
    const good = line('Meloxicam', { batchNumber: 'B-9' })
    const with2 = (bad: NewDelivery['lines'][number]) => send({ lines: [good, bad] })
    expect(await with2(line('Meloxicam', { expiryOn: dateInBaku(401) }))).toEqual([
      409,
      [['lines.1.expiryOn', 'expiry_differs']],
    ])
    expect(await with2(line('Meloxicam', { expiryOn: dateInBaku(-1) }))).toEqual([
      409,
      [['lines.1.expiryOn', 'expired']],
    ])
    expect(await with2(line('Retired'))).toEqual([409, [['lines.1.productId', 'unknown_product']]])
    expect(await send({ placeId: await store(false) })).toEqual([409, [['placeId', 'no_place']]])
    expect((await productOf('Meloxicam')).batches.map(({ number }) => number)).toEqual(['B-1'])
  })

  it("#70: the clinic's first stock has no supplier and no document, twice too; a document needs its supplier; a receptionist takes none in", async () => {
    const placeId = await store()
    const first = { placeId, supplier: null, documentNumber: null, lines: [line('Meloxicam', { quantity: 1 })] }
    expect((await receive(first)).status).toBe(200)
    expect((await receive(first)).status).toBe(200)
    expect((await receive({ ...first, documentNumber: 'INV-3' })).status).toBe(400)
    expect((await receive({ ...first, lines: [line('Meloxicam', { quantity: 0.0001 })] })).status).toBe(400)
    expect((await receive(first, { login: logins.receptionist })).status).toBe(403)
  })
})
