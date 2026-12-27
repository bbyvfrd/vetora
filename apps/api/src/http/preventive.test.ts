import type {
  NewAdministration,
  NewPreventiveRecord,
  PatientPreventive,
  Products,
  Protocols,
  StaffRole,
  VisitAdministrations,
  VisitInvoice,
} from '@vetora/contracts'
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
 * What is given on a schedule through the API (#91, #92; spec #90; ADR 0017), seam 2: a vaccine given at a visit with its
 * record and what is due next, what was given elsewhere, a record taken off, the clinic's
 * protocols, retries and races, what is refused, and the matrix. What the database refuses whatever
 * the API does is src/platform/db/preventive-care.test.ts.
 */
describe.skipIf(!databaseTestsEnabled())('preventive care (#91, #92, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  const logins = {} as Record<Exclude<StaffRole, 'manager'>, Login>
  let vet: Login
  const species = { dog: '', cat: '' }
  let vaccine: string
  let syringe: string
  let bottle: string

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'preventive.test')
    await migrator.query("select set_config('app.migration', 'preventive.test', false)")
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    for (const role of ['veterinarian', 'assistant', 'receptionist', 'groomer'] as const) {
      logins[role] = await practice.addStaff(role, [role])
    }
    vet = logins.veterinarian
    await loadProducts({
      migratorUrl: urls.migrator,
      practiceCode: practice.slug,
      products: [
        {
          names: { en: 'Nobivac Rabies' },
          kind: 'drug',
          stockUnit: 'ampoule',
          isControlled: false,
          requiresPrescription: false,
          currency: 'AZN',
          doses: [],
          priceMinor: 1500,
        },
        {
          names: { en: 'Syringe' },
          kind: 'consumable',
          stockUnit: 'piece',
          isControlled: false,
          requiresPrescription: false,
          currency: 'AZN',
          doses: [],
          priceMinor: 30,
        },
      ],
    })
    const { products } = await read<Products>('/products')
    const named = (name: string) => products.find((item) => item.names.en === name)?.id as string
    vaccine = named('Nobivac Rabies')
    syringe = named('Syringe')
    bottle = (await receiveLot(urls, practice, { product: 'Nobivac Rabies' })).id
    const listed = await read<{ species: { id: string; code: string }[] }>('/species')
    for (const code of ['dog', 'cat'] as const) {
      species[code] = listed.species.find((item) => item.code === code)?.id as string
    }
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  const read = async <T>(path: string, login = vet) => {
    const response = await practice.request(login, path)
    expect(response.status, path).toBe(200)
    return (await response.json()) as T
  }
  const visited = (kind: keyof typeof species = 'dog') => startVisit(practice, vet, species[kind])
  const preventive = (patientId: string) => read<PatientPreventive>(`/patients/${patientId}/preventive`)
  /** The protocol of that English name for the patient's species. */
  const protocolOf = async (patientId: string, name = 'Rabies') =>
    (await preventive(patientId)).protocols.find((item) => item.name.en === name)?.id as string

  type Schedule = NonNullable<NewAdministration['schedule']>
  const give = (
    visitId: string,
    schedule?: Schedule,
    { id = uuidv7(), login = vet, ...over }: Partial<NewAdministration> & { id?: string; login?: Login } = {},
  ) =>
    practice.request(login, `/visits/${visitId}/administrations/${id}`, {
      method: 'PUT',
      body: {
        productId: vaccine,
        lotId: bottle,
        given: { dose: 1, route: 'subcutaneous' },
        quantity: 1,
        schedule,
        ...over,
      },
    })
  const nextIn = (protocolId: string, days: number | null): Schedule => ({
    protocolId,
    nextDueOn: days === null ? null : dateInBaku(days),
  })
  /** How many of each were written for a patient. */
  const written = async (patientId: string) => {
    const s = ident(practice.schema)
    const { rows } = await migrator.query<Record<string, number>>(
      `select (select count(*)::int from ${s}.preventive_record where patient_id = $1) as records,
              (select count(*)::int from ${s}.due_item where patient_id = $1 and status = 'due') as due,
              (select count(*)::int from ${s}.administration a join ${s}.encounter e on e.id = a.encounter_id
               where e.patient_id = $1) as given`,
      [patientId],
    )
    return rows[0]
  }

  it('PT-3: a vaccine is given, charged and recorded at once, with its batch and what is due next', async () => {
    const visit = await visited()
    const before = await preventive(visit.patientId)
    expect(before).toMatchObject({ records: [], due: [] })
    expect(before.protocols.map((item) => [item.kind, item.name.en, item.interval])).toEqual([
      ['vaccine', 'Rabies', { days: 365, young: null }],
      [
        'vaccine',
        'Distemper, hepatitis, parvovirus, leptospirosis',
        { days: 365, young: { untilWeeks: 16, days: 21 } },
      ],
      ['deworming', 'Deworming', { days: 90, young: { untilWeeks: 26, days: 30 } }],
      ['parasite', 'Fleas and ticks', { days: 30, young: null }],
    ])

    const schedule = nextIn(await protocolOf(visit.patientId), 365)
    const administrationId = uuidv7()
    const answered = await give(visit.id, schedule, { id: administrationId, login: logins.assistant })
    expect(answered.status).toBe(200)
    const after = await preventive(visit.patientId)
    const protocol = {
      id: schedule.protocolId,
      kind: 'vaccine',
      name: { az: 'Quduzluq', ru: 'Бешенство', en: 'Rabies' },
    }
    expect(((await answered.json()) as VisitAdministrations).administrations).toMatchObject([
      { id: administrationId, schedule: { protocol, nextDueOn: schedule.nextDueOn } },
    ])
    expect(after.records).toEqual([
      {
        id: expect.any(String),
        protocol,
        givenOn: dateInBaku(0),
        nextDueOn: schedule.nextDueOn,
        source: {
          at: 'visit',
          visitId: visit.id,
          administrationId,
          names: { az: null, ru: null, en: 'Nobivac Rabies' },
          strength: null,
          batch: { number: expect.any(String), expiryOn: expect.any(String) },
        },
        recordedBy: { id: logins.assistant.userId, displayName: 'Staff assistant' },
      },
    ])
    expect(after.due).toMatchObject([{ status: 'due', recheck: null, protocol, dueOn: schedule.nextDueOn }])
    const { invoice } = await read<VisitInvoice>(`/visits/${visit.id}/invoice`)
    expect(invoice?.totalMinor).toBe(1500)
  })

  it('the product goes under the protocol it went under last, for that species alone', async () => {
    const [dog, cat] = [await visited(), await visited('cat')]
    const offered = async (patientId: string) =>
      (await preventive(patientId)).protocols.filter((item) => item.productIds.includes(vaccine)).map(({ id }) => id)
    const [rabies, combined] = [
      await protocolOf(dog.patientId),
      await protocolOf(dog.patientId, 'Distemper, hepatitis, parvovirus, leptospirosis'),
    ]
    await give(dog.id, nextIn(rabies, 365))
    expect(await offered(dog.patientId)).toEqual([rabies])
    await give(dog.id, nextIn(combined, 365))
    expect(await offered((await visited()).patientId)).toEqual([combined])
    expect(await offered(cat.patientId)).toEqual([])
  })

  it('a newer one closes what was due and opens the next; with none to follow nothing stays due', async () => {
    const visit = await visited()
    const [rabies, worms] = [await protocolOf(visit.patientId), await protocolOf(visit.patientId, 'Deworming')]
    await give(visit.id, nextIn(worms, 90))
    await give(visit.id, nextIn(rabies, 21))
    await give(visit.id, nextIn(rabies, 365))
    const due = async () =>
      (await preventive(visit.patientId)).due.map(({ protocol, dueOn }) => [protocol?.name.en, dueOn])
    expect(await due()).toEqual([
      ['Deworming', dateInBaku(90)],
      ['Rabies', dateInBaku(365)],
    ])
    await give(visit.id, nextIn(rabies, null))
    expect(await due()).toEqual([['Deworming', dateInBaku(90)]])
    const { rows } = await migrator.query(
      `select status from ${ident(practice.schema)}.due_item where patient_id = $1 and protocol_id = $2`,
      [visit.patientId, rabies],
    )
    expect(rows).toEqual([{ status: 'done' }, { status: 'done' }])
  })

  it('many given at once leave one due, and the same sent at once is given once', async () => {
    const [visit, second] = [await visited(), await visited()]
    const rabies = await protocolOf(visit.patientId)
    const many = await Promise.all([1, 2, 3, 4, 5].map((day) => give(visit.id, nextIn(rabies, 300 + day))))
    expect(many.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200])
    expect(await written(visit.patientId)).toEqual({ records: 5, due: 1, given: 5 })

    const [id, schedule] = [uuidv7(), nextIn(rabies, 365)]
    const same = await Promise.all([1, 2, 3].map(() => give(second.id, schedule, { id })))
    expect(same.map(({ status }) => status)).toEqual([200, 200, 200])
    expect(await written(second.patientId)).toEqual({ records: 1, due: 1, given: 1 })
    // The same act recorded otherwise is not the same.
    for (const other of [undefined, nextIn(rabies, 364), { ...schedule, nextDueOn: null }]) {
      expect((await give(second.id, other, { id })).status).toBe(409)
    }
  })

  it('PT-3: what cannot be recorded is not given either', async () => {
    const [dog, cat] = [await visited(), await visited('cat')]
    const [rabies, catRabies] = [await protocolOf(dog.patientId), await protocolOf(cat.patientId)]
    const syringes = await receiveLot(urls, practice, { product: 'Syringe' })
    for (const [status, schedule, over] of [
      [404, nextIn(catRabies, 365), {}],
      [404, nextIn(uuidv7(), 365), {}],
      [400, nextIn(rabies, 0), {}],
      [400, nextIn(rabies, 365), { productId: syringe, lotId: syringes.id, given: null }],
    ] as [number, Schedule, Partial<NewAdministration>][]) {
      expect((await give(dog.id, schedule, over)).status, JSON.stringify([schedule, over])).toBe(status)
    }
    expect(await written(dog.patientId)).toEqual({ records: 0, due: 0, given: 0 })
    const { invoice } = await read<VisitInvoice>(`/visits/${dog.id}/invoice`)
    expect(invoice).toBeNull()
  })

  /** Given elsewhere, `ago` days before today; the next one so many days after today. */
  const elsewhere = (
    protocolId: string,
    ago: number,
    next: number | null,
    over: Partial<NewPreventiveRecord> = {},
  ) => ({
    protocolId,
    givenOn: dateInBaku(-ago),
    nextDueOn: next === null ? null : dateInBaku(next),
    product: 'Rabisin',
    batchNumber: 'P-7',
    ...over,
  })
  const write = (patientId: string, body: NewPreventiveRecord, { id = uuidv7(), login = logins.receptionist } = {}) =>
    practice.request(login, `/patients/${patientId}/preventive/${id}`, { method: 'PUT', body })
  const takeOff = (patientId: string, id: string, login = vet) =>
    practice.request(login, `/patients/${patientId}/preventive/${id}/remove`, { method: 'POST' })
  const dueOn = async (patientId: string) => (await preventive(patientId)).due.map((item) => item.dueOn)

  it('what was given elsewhere is written down; one older than the latest changes nothing that is due', async () => {
    const visit = await visited()
    const { patientId } = visit
    const rabies = await protocolOf(patientId)
    const id = uuidv7()
    const body = elsewhere(rabies, 400, -35)
    for (const _ of [1, 2]) expect((await write(patientId, body, { id })).status).toBe(200)
    expect(await preventive(patientId)).toMatchObject({
      records: [
        {
          id,
          givenOn: body.givenOn,
          nextDueOn: body.nextDueOn,
          source: { at: 'elsewhere', product: 'Rabisin', batchNumber: 'P-7' },
          recordedBy: { id: logins.receptionist.userId },
        },
      ],
      due: [{ dueOn: body.nextDueOn }],
    })
    await give(visit.id, nextIn(rabies, 365))
    await write(patientId, elsewhere(rabies, 30, 335))
    expect(await dueOn(patientId)).toEqual([dateInBaku(365)])
    // The page lists them by day, whatever order they were written in.
    expect((await preventive(patientId)).records.map(({ givenOn }) => givenOn)).toEqual([0, -30, -400].map(dateInBaku))
    const blank = elsewhere(await protocolOf(patientId, 'Deworming'), 0, null, { product: ' ', batchNumber: '' })
    await write(patientId, blank)
    expect((await preventive(patientId)).records[0]?.source).toEqual({
      at: 'elsewhere',
      product: null,
      batchNumber: null,
    })
  })

  it('what was given elsewhere cannot be of another day than it can have been, of another species, or another record', async () => {
    const [{ patientId }, other, cat] = [await visited(), await visited(), await visited('cat')]
    const rabies = await protocolOf(patientId)
    const id = uuidv7()
    await write(other.patientId, elsewhere(rabies, 10, 355), { id })
    for (const [status, body, options] of [
      [400, elsewhere(rabies, -1, 365), {}],
      [400, elsewhere(rabies, 10, -10), {}],
      [404, elsewhere(await protocolOf(cat.patientId), 10, 355), {}],
      [409, elsewhere(rabies, 10, 355), { id }],
      [403, elsewhere(rabies, 10, 355), { login: logins.groomer }],
    ] as [number, NewPreventiveRecord, { id?: string; login?: Login }][]) {
      expect((await write(patientId, body, options)).status, JSON.stringify(body)).toBe(status)
    }
    expect((await write(other.patientId, elsewhere(rabies, 11, 355), { id })).status).toBe(409)
    expect((await write(uuidv7(), elsewhere(rabies, 10, 355))).status).toBe(404)
    await migrator.query(`update ${ident(practice.schema)}.patient set birth_date = $2 where id = $1`, [
      patientId,
      dateInBaku(-5),
    ])
    expect((await write(patientId, elsewhere(rabies, 10, 355))).status).toBe(400)
    expect(await written(patientId)).toEqual({ records: 0, due: 0, given: 0 })
  })

  it('a record taken off that was not the latest leaves what is due, and what was finished by hand, as it is', async () => {
    const { patientId } = await visited()
    const rabies = await protocolOf(patientId)
    const [older, latest] = [uuidv7(), uuidv7()]
    await write(patientId, elsewhere(rabies, 700, -335), { id: older })
    await write(patientId, elsewhere(rabies, 400, -35), { id: latest })
    const [item] = (await preventive(patientId)).due
    const done = await practice.request(logins.receptionist, `/due/${item?.id}`, {
      method: 'PUT',
      body: { status: 'done', note: 'Başqa klinikada edilib' },
      headers: { 'if-match': `"${item?.version}"` },
    })
    expect(done.status).toBe(200)
    expect((await takeOff(patientId, older)).status).toBe(200)
    expect(await dueOn(patientId)).toEqual([])
    const { rows } = await migrator.query(`select status, note from ${ident(practice.schema)}.due_item where id = $1`, [
      item?.id,
    ])
    expect(rows).toEqual([{ status: 'done', note: 'Başqa klinikada edilib' }])
  })

  it('a record taken off takes what it made due with it, and the one before it counts again', async () => {
    const visit = await visited()
    const { patientId } = visit
    const rabies = await protocolOf(patientId)
    const first = uuidv7()
    await write(patientId, elsewhere(rabies, 300, 65), { id: first })
    const act = uuidv7()
    await give(visit.id, nextIn(rabies, 365), { id: act })
    const latest = (await preventive(patientId)).records[0]?.id as string

    // Given at a visit, it is for whoever gives to take off.
    expect((await takeOff(patientId, latest, logins.receptionist)).status).toBe(403)
    for (const _ of [1, 2]) expect((await takeOff(patientId, latest)).status).toBe(200)
    expect(await dueOn(patientId)).toEqual([dateInBaku(65)])
    expect((await preventive(patientId)).records.map(({ id }) => id)).toEqual([first])
    expect((await takeOff(patientId, first, logins.receptionist)).status).toBe(200)
    expect(await preventive(patientId)).toMatchObject({ records: [], due: [] })
    expect((await write(patientId, elsewhere(rabies, 300, 65), { id: first })).status).toBe(409)
    expect((await takeOff((await visited()).patientId, first)).status).toBe(404)
    // What was given stays given and charged, and can be recorded rightly.
    expect((await read<VisitInvoice>(`/visits/${visit.id}/invoice`)).invoice?.totalMinor).toBe(1500)
    const again = (nextDueOn: string | null, id = act) =>
      practice.request(vet, `/visits/${visit.id}/administrations/${id}/schedule`, {
        method: 'PUT',
        body: { protocolId: rabies, nextDueOn },
      })
    for (const _ of [1, 2]) expect((await again(dateInBaku(364))).status).toBe(200)
    expect((await again(dateInBaku(363))).status).toBe(409)
    expect((await again(null, uuidv7())).status).toBe(404)
    expect(await dueOn(patientId)).toEqual([dateInBaku(364)])
  })

  it('two taken off and one given at once leave what the latest that stands says', async () => {
    const visit = await visited()
    const { patientId } = visit
    const rabies = await protocolOf(patientId)
    const ids = [uuidv7(), uuidv7(), uuidv7()]
    for (const [at, id] of ids.entries()) await write(patientId, elsewhere(rabies, 30 - at, 300 + at), { id })
    const done = await Promise.all([
      takeOff(patientId, ids[2] as string),
      takeOff(patientId, ids[1] as string),
      write(patientId, elsewhere(rabies, 60, 100)),
    ])
    expect(done.map(({ status }) => status)).toEqual([200, 200, 200])
    expect(await dueOn(patientId)).toEqual([dateInBaku(300)])
  })

  it('PT-3: a vet or a manager adds a protocol and changes it for what is given from then on', async () => {
    const visit = await visited()
    const protocols = async () => (await read<Protocols>('/preventive/protocols')).protocols
    const id = uuidv7()
    const added = {
      speciesId: species.dog,
      kind: 'vaccine' as const,
      name: { az: null, ru: null, en: 'Kennel cough' },
      interval: { days: 365, young: null },
    }
    const put = (path: string, body: unknown, login = vet, version?: number) =>
      practice.request(login, `/preventive/protocols/${path}`, {
        method: 'PUT',
        body,
        headers: version ? { 'if-match': `"${version}"` } : {},
      })
    for (const _ of [1, 2]) expect((await put(id, added)).status).toBe(200)
    expect((await put(id, { ...added, kind: 'parasite' })).status).toBe(409)
    expect((await put(uuidv7(), { ...added, speciesId: uuidv7() })).status).toBe(404)
    expect((await put(uuidv7(), { ...added, name: { az: null, ru: null, en: null } })).status).toBe(400)
    for (const role of ['assistant', 'receptionist'] as const) {
      expect((await put(uuidv7(), added, logins[role])).status).toBe(403)
    }
    expect((await protocols()).find((item) => item.id === id)).toEqual({ id, ...added, active: true, version: 1 })

    await give(visit.id, nextIn(id, 365))
    const change = { name: added.name, interval: { days: 180, young: { untilWeeks: 20, days: 28 } }, active: false }
    expect((await put(`${id}/entry`, change, vet, 2)).status).toBe(412)
    expect((await put(`${id}/entry`, change, vet, 1)).status).toBe(200)
    expect((await put(`${uuidv7()}/entry`, change, vet, 1)).status).toBe(404)
    expect((await protocols()).find((item) => item.id === id)).toMatchObject({ ...change, version: 2 })
    // No longer offered, it still names what was given under it, which stays due as the vet said.
    const after = await preventive(visit.patientId)
    expect(after.protocols.some((item) => item.id === id)).toBe(false)
    expect(after).toMatchObject({ records: [{ protocol: { id } }], due: [{ dueOn: dateInBaku(365) }] })
    expect((await give(visit.id, nextIn(id, 180))).status).toBe(404)
  })

  it('everyone but a groomer reads it; a patient who is not there answers 404', async () => {
    const { patientId } = await visited()
    for (const role of ['assistant', 'receptionist'] as const) {
      await read(`/patients/${patientId}/preventive`, logins[role])
    }
    expect((await practice.request(logins.groomer, `/patients/${patientId}/preventive`)).status).toBe(403)
    expect((await practice.request(vet, `/patients/${uuidv7()}/preventive`)).status).toBe(404)
  })
})
