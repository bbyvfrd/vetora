import type { NewStockPlace, NewTransfer, ProductStock, StaffRole, StockCount, StockPlaces } from '@vetora/contracts'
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
import { type ApiPractice, type Login, provisionApiPractice, receiveLot } from '../test-support.js'

/** Keeping the stock of a branch right through the API (spec #68; #71 places, write offs and transfers, #72 counts), seam 2. */
describe.skipIf(!databaseTestsEnabled())('moving, writing off and counting stock (#71, #72, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  const logins = {} as Record<StaffRole, Login>
  const products = {} as Record<string, string>
  const branch = uuidv7()
  /** The place provisioning made. */
  let store: string
  let storeName: string
  const schema = () => ident(practice.schema)

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'stock-control.test')
    await migrator.query("select set_config('app.migration', 'stock-control.test', false)")
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    for (const role of ['manager', 'veterinarian', 'assistant', 'receptionist'] as const) {
      logins[role] = await practice.addStaff(role, [role])
    }
    const named = (en: string, isControlled = false) => ({
      names: { en },
      kind: 'drug' as const,
      stockUnit: 'tablet' as const,
      isControlled,
      requiresPrescription: true,
      priceMinor: 300,
      currency: 'AZN' as const,
      doses: [],
    })
    await loadProducts({
      migratorUrl: urls.migrator,
      practiceCode: practice.slug,
      products: [
        named('Amoxicillin'),
        named('Meloxicam'),
        named('Carprofen'),
        named('Prednisolone'),
        named('Ketamine', true),
      ],
    })
    const { rows } = await migrator.query<{ id: string; name_en: string }>(
      `select id, name_en from ${schema()}.product`,
    )
    for (const { id, name_en } of rows) products[name_en] = id
    await migrator.query(`insert into ${schema()}.location (id, name) values ($1, 'Second branch')`, [branch])
    const [first] = await places()
    store = first?.id as string
    storeName = first?.name as string
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  type At = { login?: Login; location?: string }
  const put = (path: string, body: object, { login = logins.assistant, location }: At = {}) =>
    practice.request(login, `/stock/${path}`, { method: 'PUT', body, ...(location && { location }) })
  const read = async <T>(path: string, { login = logins.assistant, location }: At = {}): Promise<T> => {
    const response = await practice.request(login, path, location ? { location } : {})
    expect(response.status).toBe(200)
    return (await response.json()) as T
  }
  const places = async (at?: At) => (await read<StockPlaces>('/stock/places', at)).places
  const productOf = (name: string, at?: At) => read<ProductStock>(`/stock/products/${products[name]}`, at)
  /** Each batch of a product with something in it: its place, its number and what it holds. */
  const batchesOf = async (name: string, at?: At) =>
    (await productOf(name, at)).batches.map(({ place, number, onHand }) => [place.name, number, onHand])
  /** The status of an answer, and of a refusal the fields it names with why. */
  const answerOf = async (response: Response) => {
    if (response.status !== 409) return response.status
    const { errors } = (await response.json()) as { errors: { path: string[]; code: string }[] }
    return errors.map(({ path, code }) => [...path, code].join(' '))
  }
  const addPlace = async (place: Partial<NewStockPlace> = {}, at?: At) => {
    const id = uuidv7()
    expect((await put(`places/${id}`, { name: 'Fridge', kind: 'fridge', ...place }, at)).status).toBe(200)
    return id
  }
  const received = (product: string, quantity: number) =>
    receiveLot(urls, practice, { product, quantity, stockLocation: storeName })
  const transfer = (lotId: string, body: NewTransfer, { id = uuidv7(), ...at }: At & { id?: string } = {}) =>
    put(`lots/${lotId}/transfers/${id}`, body, at)
  const writeOff = (lotId: string, quantity: number, more: At & { id?: string; reason?: string } = {}) => {
    const { id = uuidv7(), reason = 'Broken', ...at } = more
    return put(`lots/${lotId}/write-offs/${id}`, { quantity, reason }, at)
  }

  it('#71: a place is added at the branch and renamed there; a receptionist adds none and another branch renames none', async () => {
    const id = await addPlace({ name: ' Cabinet 2 ', kind: 'cabinet' })
    expect((await put(`places/${id}`, { name: 'Cabinet', kind: 'cabinet' })).status).toBe(200)
    expect((await places()).find((place) => place.id === id)).toEqual({
      id,
      name: 'Cabinet',
      kind: 'cabinet',
      location: { id: practice.locationId, name: expect.any(String) },
      here: true,
      openCountId: null,
    })
    const other = await put(`places/${id}`, { name: 'Mine', kind: 'bag' }, { location: branch })
    expect(await answerOf(other)).toEqual(['taken'])
    expect((await put(`places/${id}`, { name: 'Mine', kind: 'bag' }, { login: logins.receptionist })).status).toBe(403)
    expect((await put(`places/${id}`, { name: '  ', kind: 'bag' })).status).toBe(400)
    const namesake = { name: 'cabinet', kind: 'bag' }
    expect(await answerOf(await put(`places/${uuidv7()}`, namesake))).toEqual(['name name_taken'])
    // Named as people read it: the dotted İ and the dotless I are one letter, two spaces one space.
    expect((await put(`places/${uuidv7()}`, { name: 'İçəri şkaf', kind: 'cabinet' })).status).toBe(200)
    const again = { name: 'IÇƏRI  ŞKAF', kind: 'cabinet' }
    expect(await answerOf(await put(`places/${uuidv7()}`, again))).toEqual(['name name_taken'])
    expect((await put(`places/${uuidv7()}`, namesake, { location: branch })).status).toBe(200)
  })

  it('#71: a transfer keeps the total and tops up the batch it is moved to; sent again it changes nothing', async () => {
    const fridge = await addPlace({ name: 'Cold' })
    const { id: lotId, number } = await received('Amoxicillin', 100)
    const id = uuidv7()
    const twenty = { placeId: fridge, quantity: 20 }
    const both = await Promise.all([transfer(lotId, twenty, { id }), transfer(lotId, twenty, { id })])
    expect(both.map(({ status }) => status)).toEqual([200, 200])
    expect((await transfer(lotId, { placeId: fridge, quantity: 0.5 })).status).toBe(200)
    expect(await answerOf(await transfer(lotId, { placeId: fridge, quantity: 21 }, { id }))).toEqual(['taken'])
    const { batches, movements, onHand } = await productOf('Amoxicillin')
    expect(onHand.usable).toBe(100)
    expect(batches).toMatchObject([
      { number, onHand: 79.5, place: { id: store } },
      { number, onHand: 20.5, expiryOn: batches[0]?.expiryOn, place: { id: fridge, name: 'Cold' } },
    ])
    expect(movements.map(({ kind, quantity }) => [kind, quantity]).toSorted()).toEqual(
      [
        ['receipt', 100],
        ['transfer', -20],
        ['transfer', 20],
        ['transfer', -0.5],
        ['transfer', 0.5],
      ].toSorted(),
    )
    expect(movements[0]?.by?.displayName).toBe('Staff assistant')
    const { rows } = await migrator.query(`select distinct supplier from ${schema()}.lot l where lot_number = $1`, [
      number,
    ])
    expect(rows).toEqual([{ supplier: 'Vetfarm' }])
  })

  it('#71: a transfer that cannot be says why, by the field, and leaves nothing behind', async () => {
    const elsewhere = await addPlace({ name: 'Far' }, { location: branch })
    const { id: lotId, number } = await received('Meloxicam', 10)
    const refused = async (body: Partial<NewTransfer>, at?: At) =>
      answerOf(await transfer(lotId, { placeId: elsewhere, quantity: 1, ...body }, at))
    expect(await refused({ quantity: 11 })).toEqual(['quantity more_than_on_hand'])
    expect(await refused({ placeId: uuidv7() })).toEqual(['placeId no_place'])
    expect(await refused({ placeId: store })).toEqual(['placeId same_place'])
    expect(await refused({ quantity: 0 })).toBe(400)
    // Out of the request's own branch only, and by who keeps the stock.
    expect(await refused({ placeId: store }, { location: branch })).toBe(404)
    expect(await refused({}, { login: logins.receptionist })).toBe(403)
    const lots = `select stock_location_id from ${schema()}.lot where lot_number = $1`
    expect((await migrator.query(lots, [number])).rows).toEqual([{ stock_location_id: store }])

    // Another branch's batch of the same number that says another expiry date, then one set aside.
    await migrator.query(
      `insert into ${schema()}.lot (product_id, lot_number, stock_location_id, expiry_on, received_at)
       values ($1, $2, $3, '2031-01-31', now())`,
      [products.Meloxicam, number, elsewhere],
    )
    expect(await refused({})).toEqual(['placeId expiry_differs'])
    await migrator.query(`update ${schema()}.lot set status = 'quarantined' where id = $1`, [lotId])
    expect(await refused({})).toEqual(['placeId quarantined'])
    // Set aside, it can still be written off.
    expect(await answerOf(await writeOff(lotId, 10))).toBe(200)
  })

  it('#71: transfers in opposite directions at once all finish, a controlled product in the register of both branches', async () => {
    const far = await addPlace({ name: 'Safe' }, { location: branch })
    const { id: here, number } = await received('Ketamine', 50)
    expect((await transfer(here, { placeId: far, quantity: 25 })).status).toBe(200)
    const there = (await productOf('Ketamine', { location: branch })).batches[0]?.id as string
    const both = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        index % 2
          ? transfer(here, { placeId: far, quantity: 1 })
          : transfer(there, { placeId: store, quantity: 2 }, { location: branch }),
      ),
    )
    expect(both.map(({ status }) => status)).toEqual(Array(8).fill(200))
    expect(await batchesOf('Ketamine')).toEqual([[storeName, number, 29]])
    expect(await batchesOf('Ketamine', { location: branch })).toEqual([['Safe', number, 21]])
    const { rows } = await migrator.query<{ entries: number; balance: string }>(
      `select count(*)::int as entries, sum(quantity_delta)::text as balance from ${schema()}.controlled_drug_entry
       group by location_id order by entries`,
    )
    expect(rows).toEqual([
      { entries: 9, balance: '21' },
      { entries: 10, balance: '29' },
    ])
  })

  it('#71: a write off says why and takes no more than there is; sent again it changes nothing', async () => {
    const { id: lotId, number } = await received('Carprofen', 5)
    const id = uuidv7()
    expect((await writeOff(lotId, 2, { id, reason: 'Two broke' })).status).toBe(200)
    expect((await writeOff(lotId, 2, { id, reason: 'Two broke' })).status).toBe(200)
    expect(await answerOf(await writeOff(lotId, 1, { id }))).toEqual(['taken'])
    expect(await answerOf(await writeOff(lotId, 4))).toEqual(['quantity more_than_on_hand'])
    expect(await answerOf(await writeOff(lotId, 1, { reason: ' ' }))).toBe(400)
    expect(await answerOf(await writeOff(lotId, 1, { location: branch }))).toBe(404)
    expect(await answerOf(await writeOff(lotId, 1, { login: logins.receptionist }))).toBe(403)
    const { batches, movements } = await productOf('Carprofen')
    expect(batches).toMatchObject([{ number, onHand: 3 }])
    expect(movements[0]).toMatchObject({ kind: 'write_off', quantity: -2, reason: 'Two broke' })
  })

  it('#71: one id for two batches at once is one change; the other is told that it is taken', async () => {
    const fridge = await addPlace({ name: 'Two at once' })
    const lots = [await received('Meloxicam', 5), await received('Meloxicam', 5)]
    const id = uuidv7()
    const both = async (send: (lotId: string) => Promise<Response>) =>
      (await Promise.all(lots.map(async (lot) => answerOf(await send(lot.id))))).toSorted()
    const one = [['taken'], 200].toSorted()
    expect(await both((lotId) => writeOff(lotId, 1, { id }))).toEqual(one)
    expect(await both((lotId) => transfer(lotId, { placeId: fridge, quantity: 1 }, { id }))).toEqual(one)
  })

  describe('counts (#72)', () => {
    const open = (placeId: string, { id = uuidv7(), ...at }: At & { id?: string } = {}) =>
      put(`counts/${id}`, { placeId }, at)
    const counted = (countId: string, lotId: string, value: number | null, at?: At) =>
      put(`counts/${countId}/lines/${lotId}`, { counted: value }, at)
    const close = (countId: string, reason: string | null, login = logins.assistant) =>
      practice.request(login, `/stock/counts/${countId}/close`, { method: 'POST', body: { reason } })
    const countOf = (countId: string) => read<StockCount>(`/stock/counts/${countId}`)

    it('#72: a place has one count open, found again on the list of places; it is of the branch, and not for a receptionist', async () => {
      const place = await addPlace({ name: 'Counter', kind: 'counter' })
      const id = uuidv7()
      expect((await open(place, { id })).status).toBe(200)
      expect((await open(place, { id })).status).toBe(200)
      expect(await answerOf(await open(store, { id }))).toEqual(['taken'])
      expect(await answerOf(await open(place))).toEqual(['placeId already_open'])
      expect(await answerOf(await open(place, { location: branch }))).toEqual(['placeId no_place'])
      expect((await open(place, { login: logins.receptionist })).status).toBe(403)
      expect((await places()).find((row) => row.id === place)?.openCountId).toBe(id)
      expect(await countOf(id)).toMatchObject({
        id,
        place: { id: place, name: 'Counter' },
        openedBy: { displayName: 'Staff assistant' },
        closed: null,
        lines: [],
      })
      expect((await close(id, null)).status).toBe(200)
      expect((await places()).find((row) => row.id === place)?.openCountId).toBeNull()
      const none = await practice.request(logins.assistant, `/stock/counts/${uuidv7()}`)
      expect(none.status).toBe(404)
    })

    it('#72: a count corrects what differed when it was counted, whatever left since, and closed it stays', async () => {
      const place = await addPlace({ name: 'Shelf', kind: 'cabinet' })
      /** A batch of `product` in the counted place; its id there. */
      const batch = async (product: string, quantity: number) => {
        const lot = await received(product, quantity)
        expect((await transfer(lot.id, { placeId: place, quantity })).status).toBe(200)
        const { batches } = await productOf(product)
        return { id: batches.find((row) => row.place.id === place && row.number === lot.number)?.id as string }
      }
      const short = await batch('Prednisolone', 30)
      const same = await batch('Prednisolone', 12)
      const left = await batch('Prednisolone', 7)
      const id = uuidv7()
      expect((await open(place, { id })).status).toBe(200)
      expect((await counted(id, short.id, 20)).status).toBe(200)
      expect((await counted(id, same.id, 12)).status).toBe(200)
      expect((await writeOff(short.id, 3)).status).toBe(200)
      expect((await countOf(id)).lines.map((line) => [line.onHand, line.expected, line.counted]).toSorted()).toEqual(
        [
          [27, 30, 20],
          [12, 12, 12],
          [7, null, null],
        ].toSorted(),
      )
      expect(await answerOf(await close(id, null))).toEqual(['reason reason_required'])
      expect((await close(id, 'One box short')).status).toBe(200)
      expect((await close(id, 'One box short')).status).toBe(200)
      expect(await answerOf(await close(id, 'Mine', logins.manager))).toEqual(['closed'])
      expect(await answerOf(await counted(id, left.id, 1))).toEqual(['closed'])

      const { movements, onHand } = await productOf('Prednisolone')
      expect(onHand.usable).toBe(17 + 12 + 7)
      expect(movements.filter(({ kind }) => kind === 'count')).toMatchObject([
        { quantity: -10, reason: 'One box short', place: 'Shelf', by: { displayName: 'Staff assistant' } },
      ])
      const closed = await countOf(id)
      expect(closed.closed).toMatchObject({ by: { displayName: 'Staff assistant' }, reason: 'One box short' })
      expect(closed.lines.map(({ lotId }) => lotId).toSorted()).toEqual([short.id, same.id].toSorted())
    })

    it('#72: a batch that holds less by now than its difference takes is named, and counted again it closes', async () => {
      const place = await addPlace({ name: 'Bag', kind: 'bag' })
      const lot = await received('Carprofen', 10)
      expect((await transfer(lot.id, { placeId: place, quantity: 10 })).status).toBe(200)
      const id = uuidv7()
      await open(place, { id })
      const [line] = (await countOf(id)).lines
      const lotId = line?.lotId as string
      expect((await counted(id, lotId, 2)).status).toBe(200)
      expect((await writeOff(lotId, 5)).status).toBe(200)
      expect(await answerOf(await close(id, 'Short'))).toEqual([`lines ${lotId} count_again`])
      expect((await countOf(id)).closed).toBeNull()

      expect((await counted(id, lotId, null)).status).toBe(200)
      expect((await countOf(id)).lines).toMatchObject([{ onHand: 5, expected: null, counted: null }])
      expect((await counted(id, lotId, 2)).status).toBe(200)
      // The same number again is another counting, against what the batch holds now (ADR 0013).
      expect((await writeOff(lotId, 1)).status).toBe(200)
      expect((await counted(id, lotId, 2)).status).toBe(200)
      expect((await close(id, 'Short')).status).toBe(200)
      expect((await countOf(id)).lines).toMatchObject([{ onHand: 2, expected: 4, counted: 2 }])
    })

    it('#72: a batch of another place, a count of another branch and a number below zero are refused', async () => {
      const place = await addPlace({ name: 'Drawer', kind: 'cabinet' })
      const { id: lotId } = await received('Carprofen', 1)
      const id = uuidv7()
      await open(place, { id })
      expect((await counted(id, lotId, 1)).status).toBe(404)
      expect((await counted(id, lotId, -1)).status).toBe(400)
      expect((await counted(id, lotId, 1, { location: branch })).status).toBe(404)
      expect((await counted(id, lotId, 1, { login: logins.receptionist })).status).toBe(403)
    })
  })
})
