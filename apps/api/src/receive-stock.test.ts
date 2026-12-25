import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from './platform/db/migrator.js'
import {
  connectTestClient,
  databaseTestsEnabled,
  escapeIdentifier as ident,
  resetTestDatabase,
  type TestClient,
  type TestDatabaseUrls,
  testDatabaseUrls,
} from './platform/db/test-support.js'
import {
  type ApiPractice,
  commandEnv,
  type Login,
  provisionApiPractice,
  runCommand,
  withJsonFile,
} from './test-support.js'

/**
 * `receive-stock` (#42; spec #41, "Commands", stories 8 to 12) through the shipped entry point, as `kamal app exec`
 * runs it: two documents of one batch are one lot holding their sum, a delivery that contradicts what is on the shelf
 * or was received already changes nothing, and every row names the staff member who received it (IN-1). The products
 * come from `load-products`. Each run is a Node start through tsx, hence the timeouts (staff-commands.test.ts says
 * why).
 */
describe.skipIf(!databaseTestsEnabled())('receive-stock (spec #41, Commands; #42)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  let assistant: Login
  let schema: string

  const drug = (names: { ru?: string; en: string }) => ({
    names,
    kind: 'drug',
    stockUnit: 'ml',
    isControlled: false,
    requiresPrescription: true,
    priceMinor: 120,
    currency: 'AZN',
  })

  const line = {
    product: 'Meloxicam 0.5 mg/ml',
    lotNumber: 'MX-2207',
    expiryOn: '2028-03-31',
    quantity: 30,
    costTotalMinor: 1950,
    currency: 'AZN',
  }
  const delivery = { documentNumber: 'INV-118', supplier: 'Baku Vet Supply', lines: [line] }

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'receive-stock.test')
    await migrator.query("select set_config('app.migration', 'receive-stock.test', false)")
    practice = await provisionApiPractice(urls)
    schema = ident(practice.schema)
    assistant = await practice.addStaff('nigar', ['assistant'])
    const products = [drug({ ru: 'Мелоксикам 0,5 мг/мл', en: 'Meloxicam 0.5 mg/ml' }), drug({ en: 'Amoxicillin' })]
    const loaded = await withJsonFile(products, (file) =>
      runCommand('load-products', ['--practice', practice.slug, '--file', file], commandEnv(urls)),
    )
    expect(loaded.code, loaded.stdout).toBe(0)
  }, 30_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  const receive = (content: unknown, handle = 'nigar', practiceCode = practice.slug) =>
    withJsonFile(content, (file) =>
      runCommand(
        'receive-stock',
        ['--practice', practiceCode, '--file', file, '--received-by', handle],
        commandEnv(urls),
      ),
    )

  /** Everything a delivery writes, as it stands. */
  const stock = async () => ({
    lots: (
      await migrator.query(
        `select lot_number, expiry_on::text as expiry_on, supplier, quantity_on_hand::text as on_hand
         from ${schema}.lot order by lot_number`,
      )
    ).rows,
    receipts: (await migrator.query(`select document_number, supplier from ${schema}.goods_receipt order by id`)).rows,
    lines: (
      await migrator.query(
        `select quantity::text as quantity, cost_total_minor::text as cost from ${schema}.goods_receipt_line order by id`,
      )
    ).rows,
    movements: (
      await migrator.query(`select kind, quantity_delta::text as delta from ${schema}.stock_movement order by id`)
    ).rows,
  })

  it('two documents delivering one batch leave one lot holding their sum, with two receipt lines and two movements, every row and its audit naming who received it', async () => {
    const first = await receive(delivery)
    expect(first.code, first.stdout).toBe(0)
    expect(first.lines.at(-1)).toMatchObject({ msg: 'stock received', lines: 1 })
    // The same batch by the product's name in another language, its cost not known.
    const second = await receive({
      documentNumber: 'INV-131',
      supplier: 'Zoo Farm',
      lines: [{ ...line, product: 'мелоксикам 0,5 мг/мл', quantity: 12.5, costTotalMinor: null }],
    })
    expect(second.code, second.stdout).toBe(0)
    expect(await stock()).toEqual({
      lots: [{ lot_number: 'MX-2207', expiry_on: '2028-03-31', supplier: 'Baku Vet Supply', on_hand: '42.5' }],
      receipts: [
        { document_number: 'INV-118', supplier: 'Baku Vet Supply' },
        { document_number: 'INV-131', supplier: 'Zoo Farm' },
      ],
      lines: [
        { quantity: '30', cost: '1950' },
        { quantity: '12.5', cost: null },
      ],
      movements: [
        { kind: 'receipt', delta: '30' },
        { kind: 'receipt', delta: '12.5' },
      ],
    })

    const receivers = await migrator.query(`select distinct received_by from ${schema}.goods_receipt`)
    expect(receivers.rows).toEqual([{ received_by: assistant.userId }])
    const tables = ['goods_receipt', 'goods_receipt_line', 'lot', 'stock_movement']
    for (const table of tables) {
      const actors = await migrator.query(`select distinct created_by, updated_by from ${schema}.${table}`)
      expect(actors.rows, table).toEqual([{ created_by: assistant.userId, updated_by: assistant.userId }])
    }
    const audit = await migrator.query(
      `select distinct table_name, actor_id, source from ${schema}.audit_event
       where table_name = any($1) order by table_name`,
      [tables],
    )
    expect(audit.rows).toEqual(
      tables.map((table) => ({ table_name: table, actor_id: assistant.userId, source: 'migration:receive-stock' })),
    )

    // Nothing the operator typed is in the log: ids and counts only.
    expect(first.stdout + second.stdout).not.toMatch(/INV-1|Baku Vet|Zoo Farm|nigar|MX-2207|eloxicam/)
  }, 30_000)

  it('another expiry for a batch on the shelf, a document already received from that supplier, and a quarantined batch are refused and change nothing', async () => {
    const received = await receive({ ...delivery, documentNumber: 'INV-140', lines: [{ ...line, lotNumber: 'Q-1' }] })
    expect(received.code, received.stdout).toBe(0)
    await migrator.query(`update ${schema}.lot set status = 'quarantined' where lot_number = 'Q-1'`)
    await receive(delivery)
    const before = await stock()
    const fresh = { ...line, lotNumber: 'NEW-1' }

    // A good line comes first: it must not land either.
    const expiry = await receive({
      ...delivery,
      documentNumber: 'INV-150',
      lines: [fresh, { ...line, expiryOn: '2028-04-30' }],
    })
    expect(expiry.code).toBe(1)
    expect(expiry.lines.at(-1)).toMatchObject({ line: 1, msg: expect.stringContaining('expiry') })

    const again = await receive({ ...delivery, documentNumber: 'inv-118', supplier: 'BAKU VET SUPPLY', lines: [fresh] })
    expect(again.code).toBe(1)
    expect(again.lines.at(-1)).toMatchObject({ msg: expect.stringContaining('already received') })

    const quarantined = await receive({
      ...delivery,
      documentNumber: 'INV-151',
      lines: [fresh, { ...line, lotNumber: 'Q-1' }],
    })
    expect(quarantined.code).toBe(1)
    expect(quarantined.lines.at(-1)).toMatchObject({ line: 1, msg: expect.stringContaining('quarantined') })

    expect(await stock()).toEqual(before)
  }, 60_000)

  it('RX-4: a delivery of two batches of a controlled product waits for a batch without holding the register a dispense of it needs next (#55)', async () => {
    const loaded = await withJsonFile([{ ...drug({ en: 'Ketamine' }), isControlled: true }], (file) =>
      runCommand('load-products', ['--practice', practice.slug, '--file', file], commandEnv(urls)),
    )
    expect(loaded.code, loaded.stdout).toBe(0)
    const batch = (lotNumber: string) => ({ ...line, product: 'Ketamine', lotNumber })
    const both = (documentNumber: string) => ({ ...delivery, documentNumber, lines: [batch('K-1'), batch('K-2')] })
    expect((await receive(both('KET-1'))).code).toBe(0)

    // As a dispense does: the batch is locked, then the product.
    const dispenser = await connectTestClient(urls.migrator, 'receive-stock.test')
    await dispenser.query('begin')
    const { rows } = await dispenser.query<{ product_id: string; pid: number }>(
      `select product_id, pg_backend_pid() as pid from ${schema}.lot where lot_number = 'K-2' for no key update`,
    )
    const second = receive(both('KET-2'))
    await expect
      .poll(
        async () =>
          (await migrator.query('select from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [rows[0]?.pid]))
            .rowCount,
        { timeout: 15_000 },
      )
      .toBe(1)
    await dispenser.query(`select from ${schema}.product where id = $1 for no key update nowait`, [rows[0]?.product_id])
    await dispenser.query('commit')
    await dispenser.end()
    expect((await second).code).toBe(0)
  }, 40_000)

  it('refuses an unknown or inactive handle, an unknown practice, an unknown product, a file that is not a delivery and missing arguments, exit 1, writing nothing', async () => {
    await practice.addStaff('former', ['assistant'])
    await migrator.query(
      `update ${schema}.staff_member set active = false
       where id = (select id from control."user" where username = $1)`,
      [`former@${practice.slug}`],
    )
    const before = await stock()
    const next = { ...delivery, documentNumber: 'INV-160' }
    expect((await receive(next, 'nobody')).lines.at(-1)).toMatchObject({
      msg: expect.stringContaining('staff member'),
    })
    expect((await receive(next, 'nobody')).code).toBe(1)
    expect((await receive(next, 'former')).code).toBe(1)
    expect((await receive(next, 'nigar', 'no-such-practice')).code).toBe(1)
    const unknown = await receive({ ...next, lines: [line, { ...line, product: 'Aspirin' }] })
    expect(unknown.code).toBe(1)
    expect(unknown.lines.at(-1)).toMatchObject({ line: 1, msg: expect.stringContaining('product') })

    const files = [
      'not json',
      { ...next, lines: [] },
      { ...next, supplier: ' ' },
      { ...next, lines: [{ ...line, quantity: 0 }] },
      { ...next, lines: [{ ...line, expiryOn: '31.03.2028' }] },
      { ...next, lines: [{ ...line, costTotalMinor: undefined }] },
      { ...next, lines: [{ ...line, costTotalMinor: 19.5 }] },
    ]
    const runs = await Promise.all(files.map((content) => receive(content)))
    for (const [index, run] of runs.entries()) expect(run.code, JSON.stringify(files[index])).toBe(1)
    const missing = await withJsonFile(next, (file) =>
      runCommand('receive-stock', ['--practice', practice.slug, '--file', file], commandEnv(urls)),
    )
    expect(missing.code).toBe(1)
    expect(missing.lines.at(-1)).toMatchObject({ invalid: [{ option: '--received-by' }] })
    expect(await stock()).toEqual(before)
  }, 60_000)

  it('a practice with two branches names the one the delivery came to; without, or with a name that is not one, it is refused', async () => {
    const branch = await migrator.query<{ id: string }>(
      `insert into ${schema}.location (name) values ('Gənclik') returning id`,
    )
    const branchId = branch.rows[0]?.id
    await migrator.query(
      `insert into ${schema}.stock_location (location_id, name, kind) values ($1, 'Anbar', 'store')`,
      [branchId],
    )
    const before = await stock()
    const next = { ...delivery, documentNumber: 'INV-170' }
    const unnamed = await receive(next)
    expect(unnamed.code).toBe(1)
    expect(unnamed.lines.at(-1)).toMatchObject({ msg: expect.stringContaining('stock location') })
    expect((await receive({ ...next, location: 'Sahil' })).code).toBe(1)
    expect(await stock()).toEqual(before)

    const named = await receive({ ...next, location: 'Gənclik', stockLocation: 'anbar' })
    expect(named.code, named.stdout).toBe(0)
    // One batch at two branches is two lots: the shelf is part of what a lot is.
    const there = await migrator.query(
      `select l.quantity_on_hand::text as on_hand, m.location_id, r.location_id as receipt_location
       from ${schema}.lot l join ${schema}.stock_location s on s.id = l.stock_location_id
       join ${schema}.stock_movement m on m.lot_id = l.id
       join ${schema}.goods_receipt_line gl on gl.lot_id = l.id
       join ${schema}.goods_receipt r on r.id = gl.goods_receipt_id
       where s.location_id = $1`,
      [branchId],
    )
    expect(there.rows).toEqual([{ on_hand: '30', location_id: branchId, receipt_location: branchId }])
  }, 60_000)
})
