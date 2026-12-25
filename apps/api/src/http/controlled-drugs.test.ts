import type { ControlledDrugs, DrugRegister, StaffRole } from '@vetora/contracts'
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
import {
  type ApiPractice,
  dateInBaku,
  type Login,
  provisionApiPractice,
  receiveLot,
  startVisit,
} from '../test-support.js'

/**
 * The controlled drug register read through the API (#56; spec #54, "Contracts and routes"; stories 10 to 14), seam 2.
 * What writes it, and that nothing changes it, is src/platform/db/dispensing.test.ts (#55).
 */
describe.skipIf(!databaseTestsEnabled())('the controlled drug register (#56, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  const logins = {} as Record<StaffRole, Login>
  let dog: string
  let ketamine: string
  let plain: string
  const schema = () => ident(practice.schema)

  const named = (en: string, isControlled: boolean) => ({
    names: { en },
    kind: 'drug' as const,
    stockUnit: 'ampoule' as const,
    strength: '50 mg/ml',
    isControlled,
    requiresPrescription: true,
    priceMinor: 300,
    currency: 'AZN' as const,
    doses: [],
  })

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'controlled-drugs.test')
    await migrator.query("select set_config('app.migration', 'controlled-drugs.test', false)")
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    for (const role of ['manager', 'veterinarian', 'assistant', 'receptionist', 'groomer'] as const) {
      logins[role] = await practice.addStaff(role, [role])
    }
    await loadProducts({
      migratorUrl: urls.migrator,
      practiceCode: practice.slug,
      products: [named('Ketamine', true), named('Butorphanol', true), named('Maropitant', false)],
    })
    // Yesterday's movements are written today; whoever wrote them signs.
    await migrator.query(`update ${schema()}.practice_settings set backdate_limit_hours = 72`)
    await migrator.query(`select set_config('app.actor_id', $1, false)`, [logins.veterinarian.userId])
    const { rows } = await migrator.query<{ id: string; name_en: string }>(
      `select id, name_en from ${schema()}.product`,
    )
    const idOf = (name: string) => rows.find((row) => row.name_en === name)?.id as string
    ketamine = idOf('Ketamine')
    plain = idOf('Maropitant')
    const listed = await practice.request(logins.veterinarian, '/species')
    dog = ((await listed.json()) as { species: { id: string; code: string }[] }).species.find(
      ({ code }) => code === 'dog',
    )?.id as string
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  const read = (path: string, login = logins.manager, location = practice.locationId) =>
    practice.request(login, `/controlled-drugs${path}`, { location })
  const registerOf = async (from: string, to: string, location?: string): Promise<DrugRegister> => {
    const response = await read(`/${ketamine}/entries?from=${from}&to=${to}`, logins.manager, location)
    expect(response.status).toBe(200)
    return (await response.json()) as DrugRegister
  }
  const drugs = async (location?: string) =>
    ((await (await read('', logins.veterinarian, location)).json()) as ControlledDrugs).drugs

  /** A movement of a lot at an instant already past, as a count would write it. */
  const movedAt = (lotId: string, quantity: number, instant: string) =>
    migrator.query(
      `insert into ${schema()}.stock_movement (location_id, lot_id, quantity_delta, kind, reason, occurred_at)
       values ($1, $2, $3, 'adjustment', 'counted', $4)`,
      [practice.locationId, lotId, quantity, instant],
    )

  it('RX-4: a period in the practice time zone has its entries in order, the balance before and after, and only this location', async () => {
    const yesterday = dateInBaku(-1)
    const today = dateInBaku(0)
    const lot = await receiveLot(urls, practice, { product: 'Ketamine', quantity: 10 })
    // Half past midnight in Baku, still the day before in UTC.
    await movedAt(lot.id, -2, `${yesterday}T00:30:00+04:00`)
    await movedAt(lot.id, 1, `${today}T00:00:00+04:00`)

    const all = await registerOf(yesterday, today)
    expect(all).toMatchObject({ balanceBefore: 0, balanceAfter: 9 })
    expect(all.entries.map(({ number, quantity, balanceAfter }) => [number, quantity, balanceAfter])).toEqual([
      [1, 10, 10],
      [2, -2, 8],
      [3, 1, 9],
    ])
    expect(all.entries[0]).toEqual({
      number: 1,
      kind: 'receipt',
      occurredAt: expect.any(String),
      quantity: 10,
      balanceAfter: 10,
      batch: { number: lot.number, expiryOn: lot.expiryOn },
      delivery: { supplier: 'Vetfarm', documentNumber: lot.number },
      visit: null,
      dose: null,
      signedBy: { id: expect.any(String), displayName: expect.any(String) },
    })
    expect(await registerOf(yesterday, yesterday)).toMatchObject({
      balanceBefore: 10,
      entries: [{ number: 2, occurredAt: `${dateInBaku(-2)}T20:30:00.000Z`, delivery: null }],
      balanceAfter: 8,
    })
    expect(await registerOf(dateInBaku(-9), dateInBaku(-2))).toEqual({ balanceBefore: 0, entries: [], balanceAfter: 0 })
    expect(await registerOf(dateInBaku(1), dateInBaku(2))).toEqual({ balanceBefore: 9, entries: [], balanceAfter: 9 })

    const branch = uuidv7()
    await migrator.query(`insert into ${schema()}.location (id, name) values ($1, 'Second branch')`, [branch])
    expect(await registerOf(yesterday, today, branch)).toEqual({ balanceBefore: 0, entries: [], balanceAfter: 0 })
    const unit = { strength: '50 mg/ml', unit: 'ampoule' }
    expect(await drugs()).toEqual(
      expect.arrayContaining([
        { id: ketamine, names: { az: null, ru: null, en: 'Ketamine' }, ...unit, balance: 9 },
        { id: expect.any(String), names: { az: null, ru: null, en: 'Butorphanol' }, ...unit, balance: 0 },
      ]),
    )
    expect(await drugs()).toHaveLength(2)
    expect((await drugs(branch)).map(({ balance }) => balance)).toEqual([0, 0])
  })

  it('RX-2: an entry names its visit, patient and client, says the visit is not completed until it is, and shows the dose beside what was taken', async () => {
    const today = dateInBaku(0)
    const lot = await receiveLot(urls, practice, { product: 'Ketamine', quantity: 5 })
    const visit = await startVisit(practice, logins.veterinarian, dog)
    const given = await practice.request(logins.veterinarian, `/visits/${visit.id}/administrations/${uuidv7()}`, {
      method: 'PUT',
      body: { productId: ketamine, lotId: lot.id, given: { dose: 0.5, route: 'intravenous' }, quantity: 1 },
    })
    expect(given.status).toBe(200)

    const last = async () => (await registerOf(today, today)).entries.at(-1)
    const entry = {
      kind: 'administration',
      quantity: -1,
      dose: 0.5,
      delivery: null,
      visit: {
        id: visit.id,
        completed: false,
        patient: { id: visit.patientId, name: 'Şəkər' },
        client: { id: visit.clientId, firstName: 'Aysel', lastName: 'Məmmədova', patronymic: null },
      },
      signedBy: { id: logins.veterinarian.userId },
    }
    expect(await last()).toMatchObject(entry)
    const change = (method: 'POST' | 'PUT', path: string, version: number, body?: unknown) =>
      practice.request(logins.veterinarian, `/visits/${visit.id}${path}`, {
        method,
        headers: { 'if-match': `"${version}"` },
        body,
      })
    const note = {
      reasonForVisit: 'Limps',
      anamnesis: '',
      examination: '',
      diagnosis: '',
      treatment: '',
      recommendations: '',
    }
    expect((await change('PUT', '/note', 1, note)).status).toBe(200)
    expect((await change('POST', '/complete', 2)).status).toBe(200)
    expect(await last()).toMatchObject({ ...entry, visit: { ...entry.visit, completed: true } })
  })

  it('a period of 366 days is read; a longer one, one ending before it starts or none is refused, and a drug that is not controlled has no register', async () => {
    const status = async (query: string, id = ketamine) => (await read(`/${id}/entries${query}`)).status
    expect(await status('?from=2027-01-01&to=2028-01-01')).toBe(200)
    expect(await status('?from=2027-01-01&to=2028-01-02')).toBe(400)
    expect(await status('?from=2027-01-02&to=2027-01-01')).toBe(400)
    expect(await status('?from=2027-02-30&to=2027-03-01')).toBe(400)
    expect(await status('')).toBe(400)
    expect(await status('?from=2027-01-01&to=2027-01-01', plain)).toBe(404)
    expect(await status('?from=2027-01-01&to=2027-01-01', uuidv7())).toBe(404)
  })

  it.each([
    ['manager', 200],
    ['veterinarian', 200],
    ['assistant', 403],
    ['receptionist', 403],
    ['groomer', 403],
  ] as const)('RX-4: the register answers a %s with %i', async (role, status) => {
    expect((await read('', logins[role])).status).toBe(status)
    expect((await read(`/${ketamine}/entries?from=2027-01-01&to=2027-01-01`, logins[role])).status).toBe(status)
  })
})
