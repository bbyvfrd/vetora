import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { missingRowOf, ruleOf } from './errors.js'
import { migrate } from './migrator.js'
import {
  asPractice,
  beginAsPractice,
  databaseTestsEnabled,
  provisionTestPractice,
  refusalOf,
  resetTestDatabase,
  type TestDatabaseUrls,
  type TestPractice,
  testDatabaseUrls,
} from './test-support.js'

/**
 * Moving, writing off and counting stock (#71, #72; spec #68; ADR 0013), seam 1: what the database itself guarantees,
 * through the practice role as a request writes, whatever the code does.
 */

const CHECK_VIOLATION = '23514'
const UNIQUE_VIOLATION = '23505'

describe.skipIf(!databaseTestsEnabled())('transfers, write offs and counts (#71, #72, seam 1)', () => {
  let urls: TestDatabaseUrls
  let migrator: pg.Client
  /** vetora_app on vetora_test: what a request sees. */
  let app: pg.Client
  let practice: TestPractice
  let schema: string
  let locationId: string
  let store: string
  let fridge: string
  /** A place of another branch. */
  let elsewhere: string
  let branch: string

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = new pg.Client({ connectionString: urls.migrator, application_name: 'stock-control.test' })
    await migrator.connect()
    await migrator.query("select set_config('app.migration', 'stock-control.test', false)")
    app = new pg.Client({ connectionString: urls.app, application_name: 'stock-control.test app' })
    await app.connect()
    practice = await provisionTestPractice(urls)
    schema = pg.escapeIdentifier(practice.schema)
    const first = await migrator.query<{ id: string; location_id: string }>(
      `select id, location_id from ${schema}.stock_location`,
    )
    store = first.rows[0]?.id as string
    locationId = first.rows[0]?.location_id as string
    branch = await insert('location', { name: 'Second' })
    fridge = await insert('stock_location', { location_id: locationId, name: 'Fridge', kind: 'fridge' })
    elsewhere = await insert('stock_location', { location_id: branch, name: 'Far', kind: 'store' })
  }, 30_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
    await app?.end()
  })

  const asManager = <T>(run: (client: pg.Client) => Promise<T>) => asPractice(app, practice, run)

  /** One row of a table through `client`, or in a request of its own; its id. */
  async function insert(table: string, row: Record<string, unknown>, client?: pg.Client): Promise<string> {
    const columns = Object.keys(row)
    const write = async (on: pg.Client) => {
      const { rows } = await on.query<{ id: string }>(
        `insert into ${schema}.${table} (${columns.join(', ')})
         values (${columns.map((_, index) => `$${index + 1}`).join(', ')}) returning id`,
        Object.values(row),
      )
      return rows[0]?.id as string
    }
    return client ? write(client) : asManager(write)
  }

  /** The numbers of the batches made so far, so each test has its own. */
  let made = 0

  /** Two lots of one batch of a new product, `quantity` in the Store and none at `to`; their ids. */
  async function batch(quantity: number, { to = fridge, isControlled = false } = {}) {
    const productId = await insert('product', {
      kind: 'drug',
      name_en: 'Ketamine',
      stock_unit: 'ampoule',
      is_controlled: isControlled,
      requires_prescription: true,
      current_price_minor: 100,
    })
    made += 1
    const lotAt = (stockLocation: string) =>
      insert('lot', {
        product_id: productId,
        lot_number: `K-${made}`,
        expiry_on: '2028-05-31',
        received_at: new Date(),
        stock_location_id: stockLocation,
      })
    const from = await lotAt(store)
    await insert('stock_movement', {
      location_id: locationId,
      lot_id: from,
      quantity_delta: quantity,
      kind: 'adjustment',
    })
    return { productId, from, to: await lotAt(to) }
  }

  const move = (client: pg.Client, lotId: string, delta: number, more: Record<string, unknown>, at = locationId) =>
    insert('stock_movement', { location_id: at, lot_id: lotId, quantity_delta: delta, ...more }, client)

  /** A transfer as a handler writes it, with the two movements `deltas` says. */
  async function transfer(
    client: pg.Client,
    { from, to, quantity, deltas = [-quantity, quantity], at = locationId }: Transfer,
  ) {
    const id = await insert(
      'stock_transfer',
      { location_id: locationId, from_lot_id: from, to_lot_id: to, quantity, moved_by: practice.managerId },
      client,
    )
    const [out, into] = deltas
    if (out) await move(client, from, out, { kind: 'transfer', stock_transfer_id: id })
    if (into) await move(client, to, into, { kind: 'transfer', stock_transfer_id: id }, at)
    return id
  }
  type Transfer = { from: string; to: string; quantity: number; deltas?: number[]; at?: string }

  const balances = async (...lotIds: string[]) => {
    const { rows } = await migrator.query<{ id: string; quantity: string }>(
      `select id, quantity_on_hand::text as quantity from ${schema}.lot where id = any($1)`,
      [lotIds],
    )
    return lotIds.map((id) => rows.find((row) => row.id === id)?.quantity)
  }

  it('#71: a transfer keeps the total, within a branch and to another, and registers both of its movements for a controlled product (RX-4)', async () => {
    const near = await batch(10)
    await asManager((client) => transfer(client, { ...near, quantity: 4 }))
    expect(await balances(near.from, near.to)).toEqual(['6', '4'])

    const far = await batch(10, { to: elsewhere, isControlled: true })
    await asManager((client) => transfer(client, { ...far, quantity: 4, at: branch }))
    expect(await balances(far.from, far.to)).toEqual(['6', '4'])
    const { rows } = await migrator.query(
      `select location_id, kind, quantity_delta::text as delta, balance_after::text as balance, signed_by
       from ${schema}.controlled_drug_entry where product_id = $1 order by occurred_at, entry_no desc`,
      [far.productId],
    )
    const signed = { signed_by: practice.managerId }
    expect(rows.slice(1)).toEqual(
      expect.arrayContaining([
        { location_id: locationId, kind: 'transfer', delta: '-4', balance: '6', ...signed },
        { location_id: branch, kind: 'transfer', delta: '4', balance: '4', ...signed },
      ]),
    )
    expect(rows).toHaveLength(3)
  })

  it('#71: a transfer without its two movements, or with others, does not commit (vetora.incomplete_transfer), and takes no third', async () => {
    const lots = await batch(10)
    for (const deltas of [[], [-4], [-4, 3], [0, 4]]) {
      const refused = await refusalOf(asManager((client) => transfer(client, { ...lots, quantity: 4, deltas })))
      expect(ruleOf(refused), String(deltas)).toBe('vetora.incomplete_transfer')
      expect(missingRowOf(refused)).toBe('stock_movement')
    }
    const id = await asManager((client) => transfer(client, { ...lots, quantity: 4 }))
    const again = asManager((client) => move(client, lots.to, 1, { kind: 'transfer', stock_transfer_id: id }))
    expect(await refusalOf(again)).toMatchObject({ code: UNIQUE_VIOLATION })
    expect(await balances(lots.from, lots.to)).toEqual(['6', '4'])
  })

  it('#71: a transfer to another series, to the same place, from another branch or of a lot set aside is refused (vetora.wrong_transfer_lot)', async () => {
    const lots = await batch(10)
    const other = await batch(10)
    const wrong = async (pair: { from: string; to: string }) =>
      ruleOf(await refusalOf(asManager((client) => transfer(client, { ...pair, quantity: 1 }))))
    expect(await wrong({ from: lots.from, to: other.to })).toBe('vetora.wrong_transfer_lot')
    expect(await wrong({ from: lots.from, to: lots.from })).toBe('vetora.wrong_transfer_lot')
    const far = await batch(10, { to: elsewhere })
    expect(await wrong({ from: far.to, to: far.from })).toBe('vetora.wrong_transfer_lot')
    await asManager((client) =>
      client.query(`update ${schema}.lot set status = 'quarantined' where id = $1`, [lots.to]),
    )
    expect(await wrong(lots)).toBe('vetora.wrong_transfer_lot')
  })

  it('#71: a write off says why, and never takes more than the lot holds', async () => {
    const { from } = await batch(5, { isControlled: true })
    const writeOff = (delta: number, reason: string | null) =>
      asManager((client) => move(client, from, delta, { kind: 'write_off', reason }))
    expect(await refusalOf(writeOff(-1, null))).toMatchObject({ code: CHECK_VIOLATION })
    expect(await refusalOf(writeOff(-1, ' '))).toMatchObject({ code: CHECK_VIOLATION })
    expect(ruleOf(await refusalOf(writeOff(-6, 'Broken')))).toBe('vetora.stock_below_zero')
    await writeOff(-2, 'Broken')
    expect(await balances(from)).toEqual(['3'])
    const { rows } = await migrator.query(
      `select kind, balance_after::text as balance from ${schema}.controlled_drug_entry where lot_id = $1 order by entry_no`,
      [from],
    )
    expect(rows).toEqual([
      { kind: 'adjustment', balance: '5' },
      { kind: 'write_off', balance: '3' },
    ])
  })

  const openCount = (stockLocation = store, at = locationId) =>
    insert('stock_count', { location_id: at, stock_location_id: stockLocation, opened_by: practice.managerId })
  const count = (countId: string, lotId: string, counted: number | null) =>
    asManager((client) =>
      client.query(
        `insert into ${schema}.stock_count_line (stock_count_id, lot_id, counted, expected) values ($1, $2, $3, 999)
         on conflict (stock_count_id, lot_id) do update set counted = excluded.counted`,
        [countId, lotId, counted],
      ),
    )
  const linesOf = async (countId: string) =>
    (
      await migrator.query<{ id: string; lot_id: string; expected: string | null; counted: string | null }>(
        `select id, lot_id, expected::text, counted::text from ${schema}.stock_count_line where stock_count_id = $1`,
        [countId],
      )
    ).rows
  /** Close a count, writing a movement for each line `deltaOf` gives a difference for. */
  const close = (countId: string, deltaOf: (line: { expected: string | null; counted: string | null }) => number) =>
    asManager(async (client) => {
      for (const line of await linesOf(countId)) {
        const delta = deltaOf(line)
        if (delta)
          await move(client, line.lot_id, delta, { kind: 'count', reason: 'Counted', stock_count_line_id: line.id })
      }
      await client.query(
        `update ${schema}.stock_count set status = 'closed', closed_by = $2, closed_at = now(), reason = 'Counted'
         where id = $1`,
        [countId, practice.managerId],
      )
    })
  const difference = ({ counted, expected }: { expected: string | null; counted: string | null }) =>
    Number(counted) - Number(expected)

  it('#72: a line expects what its lot held when it was counted, whatever the statement says; what leaves after stays out of the difference', async () => {
    const short = await batch(10)
    const same = await batch(7)
    const uncounted = await batch(3)
    const countId = await openCount()
    await count(countId, short.from, 4)
    await count(countId, short.from, 9)
    await count(countId, same.from, 7)
    await count(countId, uncounted.from, 1)
    await count(countId, uncounted.from, null)
    expect((await linesOf(countId)).map(({ expected, counted }) => [expected, counted])).toEqual([
      ['10', '9'],
      ['7', '7'],
      [null, null],
    ])
    await asManager((client) => move(client, short.from, -2, { kind: 'write_off', reason: 'Broken' }))
    await close(countId, difference)
    expect(await balances(short.from, same.from, uncounted.from)).toEqual(['7', '7', '3'])
  })

  it('#72: a count closes with a movement for each line that differs and none for the others (vetora.incomplete_stock_count)', async () => {
    const short = await batch(10)
    const same = await batch(7)
    const countId = await openCount()
    await count(countId, short.from, 9)
    await count(countId, same.from, 7)
    const incomplete = async (deltaOf: Parameters<typeof close>[1]) => ruleOf(await refusalOf(close(countId, deltaOf)))
    expect(await incomplete(() => 0)).toBe('vetora.incomplete_stock_count')
    expect(await incomplete((line) => difference(line) * 2)).toBe('vetora.incomplete_stock_count')
    expect(await incomplete((line) => difference(line) || 1)).toBe('vetora.incomplete_stock_count')
    // Nor does an open count move anything, nor any count without its reason.
    const line = (await linesOf(countId)).find((row) => row.lot_id === short.from)
    const silent = asManager((client) => move(client, short.from, -1, { kind: 'count', stock_count_line_id: line?.id }))
    expect(await refusalOf(silent)).toMatchObject({
      code: CHECK_VIOLATION,
      constraint: 'stock_movement_reason_check',
    })
    const early = asManager((client) =>
      move(client, short.from, -1, { kind: 'count', reason: 'Early', stock_count_line_id: line?.id }),
    )
    expect(ruleOf(await refusalOf(early))).toBe('vetora.incomplete_stock_count')
    await close(countId, difference)
    expect(await balances(short.from, same.from)).toEqual(['9', '7'])
  })

  it('#72: a place has one open count, a count is of its own branch and its own lots, and a closed one never changes', async () => {
    const { from, to } = await batch(10)
    const countId = await openCount()
    expect(await refusalOf(openCount())).toMatchObject({ code: UNIQUE_VIOLATION })
    expect(ruleOf(await refusalOf(openCount(elsewhere)))).toBe('vetora.stock_location_mismatch')
    expect(ruleOf(await refusalOf(count(countId, to, 1)))).toBe('vetora.stock_location_mismatch')
    await count(countId, from, 10)
    await close(countId, difference)
    expect(ruleOf(await refusalOf(count(countId, from, 9)))).toBe('vetora.frozen_record')
    const reopen = asManager((client) =>
      client.query(
        `update ${schema}.stock_count set status = 'open', closed_by = null, closed_at = null where id = $1`,
        [countId],
      ),
    )
    expect(ruleOf(await refusalOf(reopen))).toBe('vetora.frozen_record')
    // Counted again another day.
    const next = await openCount()
    await close(next, difference)
  })

  it('#72: a number saved while a dispense is under way waits for it, and expects what it leaves', async () => {
    const { from } = await batch(10)
    const countId = await openCount()
    const other = new pg.Client({ connectionString: urls.app, application_name: 'stock-control.test other' })
    await other.connect()
    try {
      await beginAsPractice(other, practice)
      await move(other, from, -3, { kind: 'write_off', reason: 'Broken' })
      const { rows } = await app.query<{ pid: number }>('select pg_backend_pid() as pid')
      const counting = count(countId, from, 7)
      await expect
        .poll(
          async () =>
            (
              await migrator.query<{ blocked: number }>('select cardinality(pg_blocking_pids($1)) as blocked', [
                rows[0]?.pid,
              ])
            ).rows[0]?.blocked,
          { timeout: 5_000 },
        )
        .toBe(1)
      await other.query('commit')
      await counting
      expect(await linesOf(countId)).toMatchObject([{ expected: '7', counted: '7' }])
      await close(countId, difference)
    } finally {
      await other.end()
    }
  })
})
