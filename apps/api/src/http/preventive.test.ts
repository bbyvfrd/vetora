import type {
  NewAdministration,
  PatientPreventive,
  Products,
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
 * What is given on a schedule through the API (#91; spec #90; ADR 0017), seam 2: a vaccine given at a visit with its
 * record and what is due next, retries and races, what is refused, and the matrix. What the database refuses whatever
 * the API does is src/platform/db/preventive-care.test.ts.
 */
describe.skipIf(!databaseTestsEnabled())('preventive care (#91, seam 2)', () => {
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
    expect(after.due).toEqual([{ id: expect.any(String), protocol, dueOn: schedule.nextDueOn }])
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
      (await preventive(visit.patientId)).due.map(({ protocol, dueOn }) => [protocol.name.en, dueOn])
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

  it('everyone but a groomer reads it; a patient who is not there answers 404', async () => {
    const { patientId } = await visited()
    for (const role of ['assistant', 'receptionist'] as const) {
      await read(`/patients/${patientId}/preventive`, logins[role])
    }
    expect((await practice.request(logins.groomer, `/patients/${patientId}/preventive`)).status).toBe(403)
    expect((await practice.request(vet, `/patients/${uuidv7()}/preventive`)).status).toBe(404)
  })
})
