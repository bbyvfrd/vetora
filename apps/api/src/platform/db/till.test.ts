import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ruleOf } from './errors.js'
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
 * A day of the till closed (#64; spec #59, "`cash_day_close`"; ADR 0012), seam 1: what the database itself guarantees
 * of it, through the practice role as a request writes. The handler's side is src/http/till.test.ts.
 */
describe.skipIf(!databaseTestsEnabled())('the till closed for the day (#64, seam 1)', () => {
  let urls: TestDatabaseUrls
  let migrator: pg.Client
  let app: pg.Client
  let practice: TestPractice
  let schema: string
  let clientId: string

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = new pg.Client({ connectionString: urls.migrator, application_name: 'till.test' })
    await migrator.connect()
    await migrator.query("select set_config('app.migration', 'till.test', false)")
    app = new pg.Client({ connectionString: urls.app, application_name: 'till.test app' })
    await app.connect()
    practice = await provisionTestPractice(urls)
    schema = pg.escapeIdentifier(practice.schema)
    const owner = await asManager((client) =>
      client.query<{ id: string }>(
        `insert into ${schema}.client (first_name, last_name, preferred_language) values ('Aysel', 'Məmmədova', 'az') returning id`,
      ),
    )
    clientId = owner.rows[0]?.id as string
  }, 30_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
    await app?.end()
  })

  const asManager = <T>(run: (client: pg.Client) => Promise<T>) => asPractice(app, practice, run)

  /** A location of its own for each case, so no case closes another's day. */
  const location = async (name: string) => {
    const row = await asManager((client) =>
      client.query<{ id: string }>(`insert into ${schema}.location (name) values ($1) returning id`, [name]),
    )
    return row.rows[0]?.id as string
  }

  /** The practice's day `ahead` days from today. */
  const day = (ahead: number) =>
    `((now() at time zone (select time_zone from ${schema}.practice_settings))::date + ${ahead})`

  /** A payment with its ledger entry, as the handler writes them, counted in the day `ahead` of today. */
  const pay = async (client: pg.Client, at: string, amount: number, method = 'cash', ahead = 0) => {
    const row = await client.query<{ id: string }>(
      `insert into ${schema}.payment (location_id, client_id, method, amount_minor, business_date, received_by)
       values ($1, $2, $3, $4, ${day(ahead)}, $5) returning id`,
      [at, clientId, method, amount, practice.managerId],
    )
    await client.query(
      `insert into ${schema}.ledger_entry (client_id, kind, amount_minor, payment_id) values ($1, 'payment', $2, $3)`,
      [clientId, -amount, row.rows[0]?.id],
    )
  }

  const close = (
    client: pg.Client,
    at: string,
    of: { cash?: number; card?: number; transfer?: number; counted?: number; difference?: number; ahead?: number } = {},
  ) => {
    const { cash = 0, card = 0, transfer = 0, ahead = 0 } = of
    const counted = of.counted ?? cash
    return client.query(
      `insert into ${schema}.cash_day_close
         (location_id, business_date, expected_cash_minor, counted_cash_minor, card_total_minor, transfer_total_minor,
          difference_minor, closed_by)
       values ($1, ${day(ahead)}, $2, $3, $4, $5, $6, $7)`,
      [at, cash, counted, card, transfer, of.difference ?? counted - cash, practice.managerId],
    )
  }

  it("a close carries its day's payments by method at its location, and the difference it counted", async () => {
    const at = await location('Nizami')
    const elsewhere = await location('Gənclik')
    await asManager(async (client) => {
      await pay(client, at, 5000)
      await pay(client, at, 2000, 'card')
      await pay(client, at, 700, 'transfer')
      await pay(client, elsewhere, 900)
      await pay(client, at, 300, 'cash', -1)
    })
    for (const wrong of [
      { cash: 5900, card: 2000, transfer: 700 },
      { cash: 5000, card: 0, transfer: 700 },
      { cash: 5000, card: 2000, transfer: 0 },
    ]) {
      const refused = await refusalOf(asManager((client) => close(client, at, wrong)))
      expect(ruleOf(refused), JSON.stringify(wrong)).toBe('vetora.wrong_day_totals')
    }
    const totals = { cash: 5000, card: 2000, transfer: 700 }
    expect(
      await refusalOf(asManager((client) => close(client, at, { ...totals, counted: 4900, difference: 0 }))),
    ).toMatchObject({ constraint: 'cash_day_close_difference_check' })
    await asManager((client) => close(client, at, { ...totals, counted: 4900 }))
    // The day before, and the other location, are days of their own.
    await asManager((client) => close(client, at, { cash: 300, ahead: -1 }))
    await asManager((client) => close(client, elsewhere, { cash: 900 }))
  })

  it('a day is closed once, never before it comes, and a payment dated to it is refused after; the close is never changed', async () => {
    const at = await location('Yasamal')
    const early = await refusalOf(asManager((client) => close(client, at, { ahead: 1 })))
    expect(ruleOf(early)).toBe('vetora.day_to_come')
    await asManager((client) => close(client, at))
    expect(await refusalOf(asManager((client) => close(client, at)))).toMatchObject({
      constraint: 'cash_day_close_day_idx',
    })
    expect(ruleOf(await refusalOf(asManager((client) => pay(client, at, 1000))))).toBe('vetora.day_closed')
    await asManager((client) => pay(client, at, 1000, 'cash', 1))
    for (const sql of [
      `update ${schema}.cash_day_close set note = 'Another' where location_id = $1`,
      `delete from ${schema}.cash_day_close where location_id = $1`,
    ])
      expect(await refusalOf(asManager((client) => client.query(sql, [at])))).toMatchObject(PERMISSION_DENIED)
  })

  it('without the settings no day can be told, so none is closed', async () => {
    const at = await location('Sabunçu')
    await migrator.query('begin')
    try {
      await migrator.query(`delete from ${schema}.practice_settings`)
      const refused = migrator.query(
        `insert into ${schema}.cash_day_close
           (location_id, business_date, expected_cash_minor, counted_cash_minor, card_total_minor, transfer_total_minor,
            difference_minor, closed_by)
         values ($1, '2026-01-01', 0, 0, 0, 0, 0, $2)`,
        [at, practice.managerId],
      )
      expect(ruleOf(await refusalOf(refused))).toBe('vetora.day_to_come')
    } finally {
      await migrator.query('rollback')
    }
  })

  it('a payment and a close at once: the second of them waits, then counts what the first wrote', async () => {
    const other = new pg.Client({ connectionString: urls.app, application_name: 'till.test other' })
    await other.connect()
    try {
      const pid = (await app.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid as number
      const waiting = async () => {
        const { rows } = await migrator.query<{ waits: boolean }>(
          'select cardinality(pg_blocking_pids($1)) > 0 as waits',
          [pid],
        )
        return rows[0]?.waits
      }
      const paidFirst = await location('Xətai')
      await beginAsPractice(other, practice)
      await pay(other, paidFirst, 1000)
      const missing = refusalOf(asManager((client) => close(client, paidFirst)))
      await expect.poll(waiting).toBe(true)
      await other.query('commit')
      expect(ruleOf(await missing)).toBe('vetora.wrong_day_totals')

      const closedFirst = await location('Səbail')
      await beginAsPractice(other, practice)
      await close(other, closedFirst)
      const late = refusalOf(asManager((client) => pay(client, closedFirst, 1000)))
      await expect.poll(waiting).toBe(true)
      await other.query('commit')
      expect(ruleOf(await late)).toBe('vetora.day_closed')
    } finally {
      await other.end()
    }
  })
})
