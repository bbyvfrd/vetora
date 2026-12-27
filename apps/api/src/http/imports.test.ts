import type {
  ClientAccount,
  ClientListPreview,
  ClientListRow,
  DebtListPreview,
  DebtListRow,
  Imports,
} from '@vetora/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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
import { type ApiPractice, type Login, provisionApiPractice } from '../test-support.js'

/**
 * A clinic's own lists brought in through the API (spec #108; ADR 0021; #109 to #111), seam 2: a preview that writes
 * nothing, the import that does what it said, taking it back, and an old debt that payments settle. What the cells say
 * is import-cells.test.ts; what the database holds is src/platform/db/import.test.ts.
 */
describe.skipIf(!databaseTestsEnabled())('a clinic’s own lists (#109 to #111, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  let desk: Login

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'imports.test')
    await fresh()
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  /** A clinic nobody has used yet. */
  async function fresh() {
    await practice?.drop()
    practice = await provisionApiPractice(urls)
    desk = await practice.addStaff('aysel', ['receptionist'])
  }

  const manager = () => practice.manager
  const post = async (path: string, body?: object, login = manager()) =>
    practice.request(login, path, { method: 'POST', ...(body ? { body } : {}) })
  const previewClients = async (rows: ClientListRow[]) => {
    const response = await post('/imports/clients/preview', { language: 'az', rows })
    expect(response.status).toBe(200)
    return (await response.json()) as ClientListPreview
  }
  const importClients = async (rows: ClientListRow[], key?: string, id = uuidv7()) =>
    practice.request(manager(), `/imports/${id}/clients`, {
      method: 'PUT',
      body: { language: 'az', rows, fileName: 'müştərilər.xlsx', key: key ?? (await previewClients(rows)).key },
    })
  const previewDebts = async (rows: DebtListRow[]) =>
    (await (await post('/imports/debts/preview', { rows })).json()) as DebtListPreview
  const importDebts = async (rows: DebtListRow[], totalMinor: number, id = uuidv7()) =>
    practice.request(manager(), `/imports/${id}/debts`, {
      method: 'PUT',
      body: { rows, fileName: 'borclar.csv', totalMinor, key: (await previewDebts(rows)).key },
    })
  const count = async (table: string) => {
    const { rows } = await migrator.query(`select count(*)::int as n from ${ident(practice.schema)}.${table}`)
    return rows[0]?.n as number
  }
  const query = async (text: string) =>
    (await migrator.query(text.replaceAll('$s', ident(practice.schema)))).rows as Record<string, unknown>[]
  const codes = (row: { problems: { field: string; code: string }[] } | undefined) =>
    row?.problems.map(({ field, code }) => `${field} ${code}`)

  const LIST: ClientListRow[] = [
    { ownerName: 'Məmmədova Aysel Rauf', phone: '050 123 45 67', petName: 'Məstan', species: 'Pişik', sex: 'e' },
    // The same person, written in a hurry, with another animal.
    { ownerName: 'Memmedova Aysel', phone: '+994501234567', petName: 'Rex', species: 'it', breed: 'Alabay' },
    { ownerName: 'Məmmədova Aysel', phone: '0501234567', petName: 'məstan', species: 'cat' },
    { lastName: 'Quliyev', firstName: 'Əli', petName: 'Bobik', species: 'собака', breed: 'alabay', birthDate: '2019' },
    { ownerName: 'Əliyev Rauf', phone: '0501234567' },
    { ownerName: 'Həsənov Tural', phone: '12', petName: 'Tom', species: 'unicorn' },
    {
      ownerName: 'Həsənova Lalə',
      phone: '0552223344',
      petName: 'Kuki',
      species: 'dog',
      sex: 'кастрат',
      birthDate: '7.3.2020',
      microchip: '031098101234567',
      colour: 'ağ',
    },
    { ownerName: 'Rəhimov Orxan', phone: '0703334455', petName: 'Leo', species: 'dog', microchip: '031098101234567' },
  ]

  it('IN-1: is the manager’s alone', async () => {
    for (const path of ['/imports/clients/preview', '/imports/debts/preview', '/imports/close']) {
      expect((await post(path, path.endsWith('close') ? undefined : { rows: [] }, desk)).status).toBe(403)
    }
    expect((await practice.request(desk, '/imports')).status).toBe(403)
  })

  it('says what would become of each row and writes nothing', async () => {
    const preview = await previewClients(LIST)
    expect(preview).toMatchObject({ clients: 4, patients: 4, breeds: 1 })
    expect(preview.rows.map(({ owner, patient }) => [owner, patient])).toEqual([
      ['new', 'new'],
      ['repeated', 'new'],
      ['repeated', 'repeated'],
      ['new', 'new'],
      ['new', null],
      [null, null],
      ['new', 'new'],
      [null, null],
    ])
    expect(codes(preview.rows[1])).toEqual(['breed new_breed'])
    expect(codes(preview.rows[3])).toEqual(['phone no_phone'])
    expect(codes(preview.rows[4])).toEqual(['phone phone_shared'])
    expect(codes(preview.rows[5])).toEqual(['phone unreadable', 'species unreadable'])
    expect(codes(preview.rows[7])).toEqual(['microchip repeated'])
    expect(await count('client')).toBe(0)
    expect(await count('import_batch')).toBe(0)
  })

  it('PT-1: brings in what the preview said, once under its id', async () => {
    const id = uuidv7()
    const { key } = await previewClients(LIST)
    const response = await importClients(LIST, key, id)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      closedAt: null,
      imports: [
        {
          id,
          kind: 'clients_pets',
          fileName: 'müştərilər.xlsx',
          clients: 4,
          patients: 4,
          breeds: 1,
          debtMinor: 0,
          reverted: null,
        },
      ],
    })
    expect((await importClients(LIST, key, id)).status).toBe(200)
    expect(await count('client')).toBe(4)
    expect(
      await query(
        `select c.last_name, c.first_name, c.patronymic, c.preferred_language, k.value_normalised as phone, p.name,
           s.code, p.sex, p.is_neutered, p.birth_date::text, p.birth_date_is_estimate as rough, b.name_az as breed,
           p.microchip_number as chip, p.colour, o.valid_from = (now() at time zone 'Asia/Baku')::date as today
         from $s.client c left join $s.client_contact k on k.client_id = c.id
         left join $s.ownership o on o.client_id = c.id left join $s.patient p on p.id = o.patient_id
         left join $s.species s on s.id = p.species_id left join $s.breed b on b.id = p.breed_id
         order by c.last_name, p.name`,
      ),
    ).toEqual(
      expect.arrayContaining([
        {
          last_name: 'Həsənova',
          first_name: 'Lalə',
          patronymic: null,
          preferred_language: 'az',
          phone: '+994552223344',
          name: 'Kuki',
          code: 'dog',
          sex: 'male',
          is_neutered: true,
          birth_date: '2020-03-07',
          rough: false,
          breed: null,
          chip: '031098101234567',
          colour: 'ağ',
          today: true,
        },
        expect.objectContaining({
          last_name: 'Quliyev',
          phone: null,
          birth_date: '2019-01-01',
          rough: true,
          breed: 'Alabay',
        }),
        expect.objectContaining({ last_name: 'Əliyev', name: null }),
      ]),
    )
  })

  it('brings nobody in twice: the same list again finds everybody', async () => {
    const preview = await previewClients(LIST)
    expect(preview).toMatchObject({ clients: 0, patients: 0, breeds: 0 })
    expect(preview.rows.map(({ owner, patient }) => [owner, patient])).toEqual([
      ['known', 'known'],
      ['known', 'known'],
      ['known', 'known'],
      ['known', 'known'],
      ['known', null],
      [null, null],
      ['known', 'known'],
      [null, null],
    ])
    expect(codes(preview.rows[7])).toEqual(['microchip taken'])
  })

  it('is refused when the clinic or the list changed since the preview', async () => {
    const rows = [{ ownerName: 'Nəsirov Kamran', phone: '0504445566', petName: 'Ares', species: 'dog' }]
    const { key } = await previewClients(rows)
    const other = await importClients([...rows, { ownerName: 'Nəsirova Nigar' }], key)
    expect(other.status).toBe(409)
    expect(await other.json()).toMatchObject({ errors: [{ path: ['key'], code: 'changed' }] })
    expect((await importClients(rows)).status).toBe(200)
    expect((await importClients(rows, key)).status).toBe(409)
    expect(await query("select 1 from $s.client where last_name = 'Nəsirov'")).toHaveLength(1)
  })

  it('refuses a list too long, and one with no rows', async () => {
    expect((await post('/imports/clients/preview', { language: 'az', rows: [] })).status).toBe(400)
    const huge = await post('/imports/clients/preview', { language: 'az', rows: 'x'.repeat(9 * 1024 * 1024) })
    expect(huge.status).toBe(413)
  })

  it('BL-6: brings in debts that come to the clinic’s own total, and no others', async () => {
    const rows: DebtListRow[] = [
      { ownerName: 'Məmmədova Aysel', phone: '0501234567', amount: '40,50' },
      { ownerName: 'Məmmədova Aysel', phone: '0501234567', amount: '9.50 AZN' },
      { ownerName: 'Quliyev Əli', amount: '100' },
      { phone: '0552223344', ownerName: 'Kimsə', amount: '20' },
      { ownerName: 'Nəsirov Kamran', phone: '0504445566', amount: '0' },
      { ownerName: 'Yadov Yad', amount: '15' },
      { ownerName: 'Nəsirov Kamran', phone: '0504445566', amount: '-7' },
    ]
    const preview = await previewDebts(rows)
    expect(preview).toMatchObject({ clients: 3, totalMinor: 17000, currency: 'AZN' })
    expect(preview.rows.map(({ debt }) => debt)).toEqual(['new', 'repeated', 'new', 'new', null, null, null])
    expect(preview.rows.map(codes)).toEqual([
      [],
      [],
      [],
      ['ownerName other_name'],
      [],
      ['ownerName not_found'],
      ['amount below_zero'],
    ])
    const wrong = await importDebts(rows, 17100)
    expect(wrong.status).toBe(409)
    expect(await wrong.json()).toMatchObject({ errors: [{ path: ['totalMinor'], code: 'other_total' }] })
    expect(await count('ledger_entry')).toBe(0)

    const response = await importDebts(rows, 17000)
    expect(response.status).toBe(200)
    expect(((await response.json()) as Imports).imports[0]).toMatchObject({
      kind: 'debts',
      clients: 3,
      debtMinor: 17000,
    })
    expect(await query('select sum(balance_minor)::int as total from $s.client_balance')).toEqual([{ total: 17000 }])
    expect((await previewDebts(rows)).rows.map(codes)[0]).toEqual(['ownerName has_debt'])
  })

  const clientNamed = async (name: string) => {
    const [row] = await query(`select id from $s.client where last_name = '${name}'`)
    return row?.id as string
  }
  const account = async (clientId: string) =>
    (await (await practice.request(desk, `/clients/${clientId}/account`)).json()) as ClientAccount
  const pay = async (clientId: string, amountMinor: number, owedMinor: number) => {
    const id = uuidv7()
    const response = await practice.request(desk, `/clients/${clientId}/payments/${id}`, {
      method: 'PUT',
      body: { amountMinor, method: 'cash', receivedMinor: null, owedMinor, fiscalReceiptNumber: null },
    })
    expect(response.status).toBe(200)
    return id
  }

  it('BL-5: a payment settles the old debt, the rest is a prepayment, and a refund owes it again', async () => {
    const clientId = await clientNamed('Məmmədova')
    const opening = { invoiceId: null, visitId: null, number: null }
    expect(await account(clientId)).toMatchObject({
      balanceMinor: 5000,
      debt: { unpaid: [{ ...opening, remainderMinor: 5000 }], prepaymentMinor: 0 },
      entries: [{ kind: 'opening_balance', amountMinor: 5000, invoice: null, payment: null }],
    })
    const paymentId = await pay(clientId, 3000, 5000)
    expect((await account(clientId)).debt.unpaid).toEqual([
      expect.objectContaining({ ...opening, remainderMinor: 2000 }),
    ])
    await pay(clientId, 2500, 2000)
    const paid = await account(clientId)
    expect(paid.debt).toMatchObject({ unpaid: [], prepaymentMinor: 500 })
    expect(paid.entries[1]?.payment?.settled).toEqual([{ invoiceId: null, number: null, remainderMinor: 3000 }])

    const refund = await practice.request(manager(), `/payments/${paymentId}/refunds/${uuidv7()}`, {
      method: 'PUT',
      body: { amountMinor: 1000, method: 'cash', reason: 'Səhv' },
    })
    expect(refund.status).toBe(200)
    // What they paid ahead settles half of what is owed again.
    expect((await account(clientId)).debt).toMatchObject({
      unpaid: [{ ...opening, remainderMinor: 500 }],
      prepaymentMinor: 0,
    })
  })

  it('two of one name are told apart by a phone, and the clinic’s own name is said when a phone finds somebody else', async () => {
    const rows = [
      { ownerName: 'Orucov Vüqar', phone: '0509990011' },
      { ownerName: 'Orucov Vüqar', petName: 'Boz', species: 'pişik' },
    ]
    const nameOnly = [{ ownerName: 'Orucov Vüqar', amount: '40' }]
    expect((await importClients(rows.slice(0, 1))).status).toBe(200)
    const before = await previewDebts(nameOnly)
    expect(before).toMatchObject({ clients: 1, rows: [{ debt: 'new', client: null, problems: [] }] })
    // A namesake with no phone comes: the debt could be of either, so the preview no longer stands.
    expect((await importClients(rows.slice(1))).status).toBe(200)
    const after = await previewDebts(nameOnly)
    expect(after.key).not.toBe(before.key)
    expect(after.rows).toEqual([{ debt: null, client: null, problems: [{ field: 'ownerName', code: 'several' }] }])
    const [family] = (await previewDebts([{ ownerName: 'Orucova Nərgiz', phone: '0509990011', amount: '40' }])).rows
    expect(family).toMatchObject({ debt: 'new', client: { lastName: 'Orucov', firstName: 'Vüqar' } })
  })

  it('takes nothing back that is in use, and says so', async () => {
    const { imports } = (await (await practice.request(manager(), '/imports')).json()) as Imports
    const debts = imports.find(({ kind }) => kind === 'debts')
    const refused = await post(`/imports/${debts?.id}/revert`)
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ code: 'vetora.import_in_use' })
    expect((await post(`/imports/${uuidv7()}/revert`)).status).toBe(404)
  })

  it('takes an import back whole, and brings the same list in again', async () => {
    await fresh()
    const id = uuidv7()
    expect((await importClients(LIST, undefined, id)).status).toBe(200)
    const reverted = await post(`/imports/${id}/revert`)
    expect(reverted.status).toBe(200)
    expect(((await reverted.json()) as Imports).imports[0]?.reverted?.by.id).toBe(practice.managerId)
    for (const table of ['client', 'client_contact', 'patient', 'ownership', 'breed']) {
      expect([table, await count(table)]).toEqual([table, 0])
    }
    expect((await post(`/imports/${id}/revert`)).status).toBe(200)
    expect((await importClients(LIST)).status).toBe(200)
    expect(await count('client')).toBe(4)
  })

  it('takes a debt back that settled what was paid ahead, which is ahead again', async () => {
    const clientId = await clientNamed('Məmmədova')
    const rows = [{ ownerName: 'Məmmədova Aysel', phone: '0501234567', amount: '30' }]
    await pay(clientId, 1000, 0)
    const id = uuidv7()
    expect((await importDebts(rows, 3000, id)).status).toBe(200)
    expect((await account(clientId)).debt).toMatchObject({ unpaid: [{ remainderMinor: 2000 }], prepaymentMinor: 0 })
    expect((await post(`/imports/${id}/revert`)).status).toBe(200)
    expect((await account(clientId)).debt).toMatchObject({ unpaid: [], prepaymentMinor: 1000 })
  })

  it('a payment of a debt being taken back comes before it or after it, never between', async () => {
    const clientId = await clientNamed('Quliyev')
    const rows = [{ ownerName: 'Quliyev Əli', amount: '80' }]
    for (let round = 0; round < 8; round++) {
      const id = uuidv7()
      expect((await importDebts(rows, 8000, id)).status).toBe(200)
      const [paid, reverted] = await Promise.all([
        practice.request(desk, `/clients/${clientId}/payments/${uuidv7()}`, {
          method: 'PUT',
          body: { amountMinor: 3000, method: 'cash', receivedMinor: null, owedMinor: 8000, fiscalReceiptNumber: null },
        }),
        post(`/imports/${id}/revert`),
      ])
      expect([paid.status, reverted.status].sort()).toEqual([200, 409])
      if (paid.status === 200) return
    }
  })

  it('go live closes the import, once', async () => {
    const { imports } = (await (await practice.request(manager(), '/imports')).json()) as Imports
    const closed = (await (await post('/imports/close')).json()) as Imports
    expect(closed.closedAt).not.toBeNull()
    expect(((await (await post('/imports/close')).json()) as Imports).closedAt).toBe(closed.closedAt)
    for (const refused of [
      await post(`/imports/${imports[0]?.id}/revert`),
      await importClients([{ ownerName: 'Yeni Müştəri' }]),
    ]) {
      expect(refused.status).toBe(409)
      expect(await refused.json()).toMatchObject({ code: 'vetora.import_closed' })
    }
  })

  it('brings in as many rows as a list may have', async () => {
    await fresh()
    const rows = Array.from({ length: 5000 }, (_, index) => ({
      ownerName: `Müştəri ${index % 3000} A`,
      phone: `050${1000000 + (index % 3000)}`,
      petName: `Pet ${index}`,
      species: index % 2 ? 'it' : 'pişik',
      breed: `Cins ${index % 40}`,
    }))
    const response = await importClients(rows)
    expect(response.status).toBe(200)
    expect(((await response.json()) as Imports).imports[0]).toMatchObject({ clients: 3000, patients: 5000 })
    const { imports } = (await (await practice.request(manager(), '/imports')).json()) as Imports
    expect((await post(`/imports/${imports[0]?.id}/revert`)).status).toBe(200)
    expect(await count('patient')).toBe(0)
  }, 60_000)
})
