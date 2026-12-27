import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ruleOf } from './errors.js'
import { migrate } from './migrator.js'
import {
  asPractice,
  databaseTestsEnabled,
  provisionTestPractice,
  resetTestDatabase,
  type TestDatabaseUrls,
  type TestPractice,
  testDatabaseUrls,
} from './test-support.js'

/**
 * A clinic's own lists (#109 to #111; spec #108; ADR 0021), seam 1: what the database itself guarantees, through the
 * practice role as a request writes: the one way anything is deleted, the opening debt, and that go live closes both.
 */
describe.skipIf(!databaseTestsEnabled())('an import (#109 to #111, seam 1)', () => {
  let urls: TestDatabaseUrls
  let app: pg.Client
  let practice: TestPractice
  let schema: string
  let dog: string

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    app = new pg.Client({ connectionString: urls.app, application_name: 'import.test app' })
    await app.connect()
    practice = await provisionTestPractice(urls)
    schema = pg.escapeIdentifier(practice.schema)
    dog = (await run(`select id from ${schema}.species where code = 'dog'`)).rows[0]?.id as string
  }, 30_000)

  afterAll(async () => {
    await practice?.drop()
    await app?.end()
  })

  const run = (text: string, values: unknown[] = []) =>
    asPractice(app, practice, (client) => client.query<Record<string, unknown>>(text, values))
  const refused = (request: Promise<unknown>) =>
    request.then(
      () => undefined,
      (error: { constraint?: string }) => ruleOf(error) ?? error.constraint ?? String(error),
    )
  const rowOf = (table: string, row: Record<string, unknown>) => {
    const columns = Object.keys(row)
    return {
      text: `insert into ${schema}.${table} (${columns.join(', ')})
        values (${columns.map((_, index) => `$${index + 1}`).join(', ')}) returning id`,
      values: Object.values(row),
    }
  }
  async function insert(table: string, row: Record<string, unknown>): Promise<string> {
    const { text, values } = rowOf(table, row)
    return (await run(text, values)).rows[0]?.id as string
  }
  const batch = (kind = 'clients_pets') =>
    insert('import_batch', {
      kind,
      file_name: 'list.xlsx',
      clients: 1,
      preview_key: 'a'.repeat(64),
      applied_by: practice.managerId,
    })
  const revert = (id: string) => run(`select ${schema}.revert_import($1) as done`, [id])

  /** A client, a contact, a breed, an animal and its owner row, all of one import. */
  async function brought(import_batch_id: string) {
    const clientId = await insert('client', { last_name: 'Əliyev', preferred_language: 'az', import_batch_id })
    await insert('client_contact', {
      client_id: clientId,
      kind: 'phone',
      value: '0501112233',
      value_normalised: '+994501112233',
      import_batch_id,
    })
    const breedId = await insert('breed', { species_id: dog, name_az: `Cins ${import_batch_id}`, import_batch_id })
    const patientId = await insert('patient', {
      name: 'Reks',
      species_id: dog,
      breed_id: breedId,
      sex: 'male',
      import_batch_id,
    })
    await run(
      `insert into ${schema}.ownership (patient_id, client_id, role, valid_from, import_batch_id)
       values ($1, $2, 'owner', current_date, $3)`,
      [patientId, clientId, import_batch_id],
    )
    return { clientId, breedId, patientId }
  }
  const left = async (id: string) => {
    const tables = ['client', 'breed', 'patient', 'ownership', 'ledger_entry']
    const counts = await run(
      tables
        .map(
          (table) => `select '${table}' as name, count(*)::int as n from ${schema}.${table} where import_batch_id = $1`,
        )
        .join(' union all '),
      [id],
    )
    return Object.fromEntries(counts.rows.map(({ name, n }) => [name, n]))
  }

  it('IN-6, IN-1: revert_import() deletes what an import wrote, once, under the name of who asked', async () => {
    const id = await batch()
    const { clientId } = await brought(id)
    const other = await brought(await batch())
    expect((await revert(id)).rows).toEqual([{ done: true }])
    expect(await left(id)).toEqual({ client: 0, breed: 0, patient: 0, ownership: 0, ledger_entry: 0 })
    const { rows: contacts } = await run(`select 1 from ${schema}.client_contact where client_id = $1`, [clientId])
    expect(contacts).toEqual([])
    const { rows: others } = await run(`select id from ${schema}.client where id = $1`, [other.clientId])
    expect(others).toHaveLength(1)
    const { rows: audit } = await run(
      `select table_name, actor_id from ${schema}.audit_event where action = 'delete' order by table_name`,
    )
    expect(audit).toEqual(
      ['breed', 'client', 'client_contact', 'ownership', 'patient'].map((table_name) => ({
        table_name,
        actor_id: practice.managerId,
      })),
    )
    expect((await revert(id)).rows).toEqual([{ done: false }])
  })

  it('takes nothing back when something else names what it brought', async () => {
    const id = await batch()
    const { patientId } = await brought(id)
    await insert('patient_problem', { patient_id: patientId, title: 'Otitis' })
    expect(await refused(revert(id))).toBe('vetora.import_in_use')
    expect(await left(id)).toEqual({ client: 1, breed: 1, patient: 1, ownership: 1, ledger_entry: 0 })
    const { rows } = await run(`select reverted_at from ${schema}.import_batch where id = $1`, [id])
    expect(rows).toEqual([{ reverted_at: null }])
  })

  it('takes no client back whose phone somebody added since', async () => {
    const id = await batch()
    const { clientId } = await brought(id)
    await insert('client_contact', {
      client_id: clientId,
      kind: 'phone',
      value: '1',
      value_normalised: '+994551112233',
    })
    expect(await refused(revert(id))).toBe('vetora.import_in_use')
  })

  it('leaves a breed another animal has by now', async () => {
    const id = await batch()
    const { breedId } = await brought(id)
    await insert('patient', { name: 'Bobik', species_id: dog, breed_id: breedId, sex: 'male' })
    expect((await revert(id)).rows).toEqual([{ done: true }])
    expect(await left(id)).toMatchObject({ client: 0, patient: 0, breed: 1 })
  })

  it('IN-6: the practice deletes and changes nothing of an import itself', async () => {
    const id = await batch()
    await brought(id)
    expect(await refused(run(`delete from ${schema}.client where import_batch_id = $1`, [id]))).toMatch(/denied/)
    expect(await refused(run(`update ${schema}.import_batch set clients = 2 where id = $1`, [id]))).toMatch(/denied/)
  })

  it('BL-6: an opening debt is an import’s, one for a client, and above zero', async () => {
    const id = await batch('debts')
    const { clientId } = await brought(id)
    const debt = (row: object) =>
      refused(
        insert('ledger_entry', {
          client_id: clientId,
          kind: 'opening_balance',
          amount_minor: 5000,
          import_batch_id: id,
          ...row,
        }),
      )
    expect(await debt({ amount_minor: -5000 })).toBe('ledger_entry_opening_balance_check')
    expect(await debt({ import_batch_id: null })).toBe('ledger_entry_opening_balance_check')
    expect(await debt({ client_id: null })).toBe('ledger_entry_opening_balance_check')
    expect(await debt({ kind: 'adjustment' })).toBe('ledger_entry_opening_balance_check')
    expect(await debt({})).toBeUndefined()
    expect(await debt({})).toBe('ledger_entry_opening_balance_idx')
  })

  it('BL-5: payments settle an opening debt up to the whole of it, and of nobody else', async () => {
    const id = await batch('debts')
    const { clientId } = await brought(id)
    const another = await brought(await batch())
    const entry = await insert('ledger_entry', {
      client_id: clientId,
      kind: 'opening_balance',
      amount_minor: 5000,
      import_batch_id: id,
    })
    const pay = (client: string, amount: number, settled: number, of: object = { opening_entry_id: entry }) =>
      refused(
        asPractice(app, practice, async (db) => {
          const { rows } = await db.query<{ id: string }>(
            `insert into ${schema}.payment
               (client_id, method, amount_minor, currency, location_id, occurred_at, business_date, received_by)
             select $1, 'cash', $2, 'AZN', location.id, now(), (now() at time zone settings.time_zone)::date, $3
             from ${schema}.location, ${schema}.practice_settings settings returning id`,
            [client, amount, practice.managerId],
          )
          const payment_id = rows[0]?.id
          const entered = rowOf('ledger_entry', {
            client_id: client,
            kind: 'payment',
            amount_minor: -amount,
            payment_id,
          })
          await db.query(entered.text, entered.values)
          const allocated = rowOf('payment_allocation', { payment_id, amount_minor: settled, ...of })
          await db.query(allocated.text, allocated.values)
        }),
      )
    expect(await pay(clientId, 3000, 3000, {})).toBe('payment_allocation_of_check')
    expect(await pay(another.clientId, 3000, 3000)).toBe('vetora.incomplete_allocation')
    expect(await pay(clientId, 2000, 3000)).toBe('vetora.incomplete_allocation')
    expect(await pay(clientId, 3000, 3000)).toBeUndefined()
    expect(await pay(clientId, 3000, 3000)).toBe('vetora.incomplete_allocation')
    expect(await pay(clientId, 3000, 2000)).toBeUndefined()
    expect(await refused(revert(id))).toBe('vetora.import_in_use')
  })

  it('a practice whose settings are not there brings nothing in and takes nothing back', async () => {
    const id = await batch()
    const migrator = new pg.Client({ connectionString: urls.migrator, application_name: 'import.test migrator' })
    await migrator.connect()
    try {
      for (const text of [
        `insert into ${schema}.import_batch (kind, file_name, preview_key, applied_by)
         values ('debts', 'x', '${'a'.repeat(64)}', '${practice.managerId}')`,
        `select ${schema}.revert_import('${id}')`,
      ]) {
        await migrator.query('begin')
        await migrator.query(`select set_config('app.migration', 'import.test', true)`)
        await migrator.query(`delete from ${schema}.practice_settings`)
        expect(await refused(migrator.query(text))).toBe('vetora.import_closed')
        await migrator.query('rollback')
      }
    } finally {
      await migrator.end()
    }
  })

  it('go live closes the import: nothing is brought in or taken back', async () => {
    const id = await batch()
    await run(`update ${schema}.practice_settings set go_live_at = now()`)
    expect(await refused(batch())).toBe('vetora.import_closed')
    expect(await refused(revert(id))).toBe('vetora.import_closed')
  })
})
