import type {
  Appointment,
  ClientRecord,
  PatientRecord,
  PatientsFound,
  ProblemList,
  Queue,
  ScheduleSetup,
  SpeciesList,
  Visit,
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
import { type ApiPractice, dateInBaku, type Login, provisionApiPractice } from '../test-support.js'

/** Finding a patient, their page, and keeping it current (#84, #85; spec #83; CR-6, PT-1, PT-2, PT-4), seam 2. */
describe.skipIf(!databaseTestsEnabled())('the patients (#84, #85, seam 2)', () => {
  let urls: TestDatabaseUrls
  let practice: ApiPractice
  let desk: Login
  let vet: Login
  let groomer: Login
  let species: SpeciesList['species']
  let setup: ScheduleSetup
  let migrator: TestClient

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'patients.test')
    await migrator.query("select set_config('app.migration', 'patients.test', false)")
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    desk = await practice.addStaff('desk', ['receptionist'])
    vet = await practice.addStaff('vet', ['veterinarian'], { name: 'Leyla Həsənova' })
    groomer = await practice.addStaff('groomer', ['groomer'])
    species = ((await (await practice.request(desk, '/species')).json()) as SpeciesList).species
    setup = (await (await practice.request(desk, '/schedule/setup')).json()) as ScheduleSetup
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  const send =
    (method: 'PUT' | 'POST') =>
    (path: string, body?: unknown, login = desk, version?: number) =>
      practice.request(login, path, {
        method,
        body,
        headers: version ? { 'if-match': `"${version}"` } : undefined,
      })
  const put = send('PUT')
  const post = send('POST')
  const idOf = (code: string) => species.find((item) => item.code === code)?.id as string

  const newClient = (over: Record<string, unknown> = {}) => ({
    type: 'new',
    id: uuidv7(),
    firstName: 'Aysel',
    lastName: 'Məmmədova',
    phone: `+994 50 ${Math.floor(1_000_000 + Math.random() * 8_999_999)}`,
    preferredLanguage: 'az',
    ...over,
  })
  const details = (over: Record<string, unknown> = {}) => ({
    name: 'Reks',
    speciesId: idOf('dog'),
    sex: 'male',
    birthDateIsEstimate: false,
    isNeutered: false,
    ...over,
  })

  /** Register an animal and its owner; their ids. */
  async function registered(animal: Record<string, unknown> = {}, owner: Record<string, unknown> = newClient()) {
    const patient = { type: 'new', id: uuidv7(), ...details(animal) }
    expect((await put('/registrations', { client: owner, patient })).status).toBe(200)
    return { clientId: owner.id as string, patientId: patient.id }
  }
  type Who = Awaited<ReturnType<typeof registered>>

  const existing = ({ clientId, patientId }: Who) => ({
    client: { type: 'existing', id: clientId },
    patient: { type: 'existing', id: patientId },
  })
  async function startVisit(who: Who): Promise<string> {
    const id = uuidv7()
    expect((await put(`/visits/${id}`, existing(who), vet)).status).toBe(200)
    return id
  }
  async function weigh(visitId: string, value: number) {
    const reading = { kind: 'weight', value, unit: 'kg' }
    expect((await put(`/visits/${visitId}/observations/${uuidv7()}`, reading, vet)).status).toBe(200)
  }

  let hours = 0
  /** Book them today, at an hour of its own; the appointment's id. */
  async function book(who: Who, type = 'Consultation') {
    const id = uuidv7()
    hours += 1
    const response = await tryToBook(who, id, type)
    expect(response.status).toBe(200)
    return id
  }
  const tryToBook = (who: Who, id = uuidv7(), type = 'Consultation') =>
    put(`/appointments/${id}`, {
      ...who,
      typeId: setup.types.find((item) => item.name.en === type)?.id,
      veterinarianId: vet.userId,
      day: dateInBaku(0),
      time: `${String(hours).padStart(2, '0')}:00`,
      roomId: null,
      reason: '',
      notes: '',
    })
  const appointment = async (id: string) =>
    (await (await practice.request(desk, `/appointments/${id}`)).json()) as Appointment

  const find = async (text: string) => {
    const response = await post('/patients/search', { text })
    expect(response.status).toBe(200)
    return (await response.json()) as PatientsFound
  }
  const record = async (id: string) => {
    const response = await practice.request(desk, `/patients/${id}`)
    expect(response.status).toBe(200)
    return (await response.json()) as PatientRecord
  }

  describe('finding one', () => {
    it('finds an animal by its name, its owner, both, its microchip and a phone, in the letters typed for them', async () => {
      const owner = newClient({ lastName: 'Quliyeva', firstName: 'Günəş', phone: '050 777 11 22' })
      const tosca = await registered({ name: 'Şimşək', microchipNumber: '643094100777001' }, owner)
      await registered({ name: 'Şimşək' }, newClient({ lastName: 'Rzayev' }))
      const names = async (text: string) => (await find(text)).patients.map(({ id }) => id)

      expect(await names('simsek')).toHaveLength(2)
      expect(await names('gunes quliyeva')).toEqual([tosca.patientId])
      expect(await names('ŞİMŞƏK quli')).toEqual([tosca.patientId])
      expect(await names('100777')).toEqual([tosca.patientId])
      expect(await names('0507771122')).toEqual([tosca.patientId])
      expect(await names('simsek yox')).toEqual([])
      expect(await names('+')).toEqual([])
    })

    it('says whose it is and when it was seen, and with nothing typed answers the ones seen last', async () => {
      const first = await registered({ name: 'Birinci' })
      const second = await registered({ name: 'İkinci' })
      await startVisit(first)
      await startVisit(second)
      const { patients } = await find('')
      expect(patients.slice(0, 2).map(({ name }) => name)).toEqual(['İkinci', 'Birinci'])
      expect(patients[0]).toMatchObject({
        lifeStatus: 'alive',
        owner: { id: second.clientId, lastName: 'Məmmədova' },
        lastSeenAt: expect.stringMatching(/Z$/),
      })
      expect((await find('birinci')).patients[0]?.id).toBe(first.patientId)
    })

    it('is not for a groomer', async () => {
      const { patientId } = await registered()
      expect((await post('/patients/search', { text: '' }, groomer)).status).toBe(403)
      expect((await practice.request(groomer, `/patients/${patientId}`)).status).toBe(403)
    })
  })

  describe('the page', () => {
    it('PT-2: holds every visit but the cancelled, their weights in order, and what is booked', async () => {
      const who = await registered({ name: 'Ağca', birthDate: '2020-02-02' })
      const visit = await startVisit(who)
      await weigh(visit, 12.4)
      await weigh(visit, 12.1)
      const mistake = await startVisit(who)
      await weigh(mistake, 99)
      expect((await post(`/visits/${mistake}/cancel`, undefined, vet, 1)).status).toBe(200)
      const setup = (await (await practice.request(desk, '/schedule/setup')).json()) as { types: { id: string }[] }
      const plan = { day: dateInBaku(3), time: '10:00', roomId: null, reason: '', notes: '' }
      const booked = await put(`/appointments/${uuidv7()}`, {
        ...who,
        typeId: setup.types[0]?.id,
        veterinarianId: vet.userId,
        ...plan,
      })
      expect(booked.status).toBe(200)

      const page = await record(who.patientId)
      expect(page).toMatchObject({
        name: 'Ağca',
        species: { en: 'Dog' },
        birthDate: '2020-02-02',
        lifeStatus: 'alive',
        owner: { id: who.clientId, from: dateInBaku(0), balance: null },
        earlierOwners: [],
        alerts: [],
        problems: [],
      })
      expect(page.visits.map(({ id }) => id)).toEqual([visit])
      expect(page.visits[0]?.veterinarian.displayName).toBe('Leyla Həsənova')
      expect(page.weights.map(({ kg }) => kg)).toEqual([12.4, 12.1])
      expect(page.appointments).toMatchObject([{ status: 'unconfirmed', type: { en: 'Consultation' } }])
    })

    it('answers 404 for a patient that is not there', async () => {
      expect((await practice.request(desk, `/patients/${uuidv7()}`)).status).toBe(404)
    })
  })

  describe('the problem list', () => {
    const problem = (over: Record<string, unknown> = {}) => ({ title: 'Otit', note: '', visitId: null, ...over })

    it('CR-6: a problem opened at one visit is there at the next, which resolves it, and it can be opened again', async () => {
      const who = await registered()
      const first = await startVisit(who)
      const path = `/patients/${who.patientId}/problems/${uuidv7()}`
      const opened = await put(path, problem({ visitId: first, note: 'sol qulaq' }), vet)
      expect(opened.status).toBe(200)
      // The same request again changes nothing; another problem under the id is refused.
      expect((await put(path, problem({ visitId: first, note: 'sol qulaq' }), vet)).status).toBe(200)
      expect((await put(path, problem(), vet)).status).toBe(409)

      const second = await startVisit(who)
      const [open] = (await record(who.patientId)).problems
      expect(open).toMatchObject({ title: 'Otit', status: 'active', openedAtVisitId: first, resolvedAt: null })
      const entry = (status: string, visitId: string | null) => problem({ note: 'sol qulaq', status, visitId })
      expect((await put(`${path}/entry`, entry('resolved', second), vet, open?.version)).status).toBe(200)
      expect((await put(`${path}/entry`, entry('active', null), vet, open?.version)).status).toBe(412)

      const [resolved] = (await record(who.patientId)).problems
      expect(resolved).toMatchObject({ status: 'resolved', openedAtVisitId: first, resolvedAtVisitId: second })
      const again = await put(`${path}/entry`, entry('active', null), vet, resolved?.version)
      expect(((await again.json()) as ProblemList).problems).toMatchObject([
        { status: 'active', resolvedAt: null, resolvedAtVisitId: null, openedAtVisitId: first },
      ])
    })

    it('CR-6: names no visit of another patient, and is kept by those who treat', async () => {
      const who = await registered()
      const other = await startVisit(await registered())
      const path = `/patients/${who.patientId}/problems/${uuidv7()}`
      expect((await put(path, problem({ visitId: other }), vet)).status).toBe(404)
      expect((await put(path, problem(), desk)).status).toBe(403)
      expect((await put(`/patients/${uuidv7()}/problems/${uuidv7()}`, problem(), vet)).status).toBe(404)
      expect((await put(path, problem({ title: ' ' }), vet)).status).toBe(400)
    })
  })

  describe('the alerts', () => {
    it('stands wherever the patient is handled until it is cleared, once', async () => {
      const who = await registered({ name: 'Bars' })
      const alertId = uuidv7()
      const path = `/patients/${who.patientId}/alerts/${alertId}`
      const alert = { kind: 'behaviour', text: 'Tutanda dişləyir' }
      expect((await put(path, alert)).status).toBe(200)
      expect((await put(path, alert)).status).toBe(200)
      expect((await put(path, { ...alert, kind: 'allergy' })).status).toBe(409)

      const arrival = { ...existing(who), kind: 'walk_in', veterinarianId: null, reason: '' }
      expect((await put(`/arrivals/${uuidv7()}`, arrival)).status).toBe(200)
      const queue = (await (await practice.request(desk, '/arrivals')).json()) as Queue
      const standing = [{ id: alertId, ...alert }]
      expect(queue.arrivals.find((row) => row.patient.id === who.patientId)?.patient.alerts).toEqual(standing)
      const visitId = await startVisit(await registered({}, newClient())).then(() => startVisitFrom(queue, who))
      const visit = (await (await practice.request(vet, `/visits/${visitId}`)).json()) as Visit
      expect(visit.patient.alerts).toEqual(standing)
      expect((await appointment(await book(who))).patient.alerts).toEqual(standing)
      expect((await record(who.patientId)).alerts).toEqual(standing)

      expect(await (await post(`${path}/clear`)).json()).toEqual({ alerts: [] })
      expect((await post(`${path}/clear`)).status).toBe(200)
      expect((await post(`/patients/${who.patientId}/alerts/${uuidv7()}/clear`)).status).toBe(404)
    })

    async function startVisitFrom(queue: Queue, who: Who) {
      const visitId = uuidv7()
      const arrivalId = queue.arrivals.find((row) => row.patient.id === who.patientId)?.id
      expect((await put(`/visits/${visitId}`, { arrivalId }, vet)).status).toBe(200)
      return visitId
    }
  })

  describe('keeping it current', () => {
    it('corrects the details against the version read, and names a microchip that is another’s', async () => {
      const { patientId } = await registered({ microchipNumber: '643094100888001' })
      await registered({ microchipNumber: '643094100888002' })
      const path = `/patients/${patientId}/details`
      const { version } = await record(patientId)
      const change = details({ name: 'Rex', colour: 'Qara', notes: 'Qorxur', microchipNumber: '643094100888001' })
      expect((await put(path, change, desk, version)).status).toBe(200)
      expect((await put(path, change, desk, version)).status).toBe(412)

      const now = await record(patientId)
      expect(now).toMatchObject({ name: 'Rex', colour: 'Qara', notes: 'Qorxur', passportNumber: null })
      const taken = await put(path, { ...change, microchipNumber: '643094100888002' }, desk, now.version)
      expect(taken.status).toBe(409)
      expect(await taken.json()).toMatchObject({ errors: [{ path: ['microchipNumber'], code: 'taken' }] })
      const early = await put(path, { ...change, birthDate: dateInBaku(1) }, desk, now.version)
      expect(await early.json()).toMatchObject({ status: 400, errors: [{ path: ['birthDate'], code: 'future' }] })
      expect((await put(path, { ...change, speciesId: uuidv7() }, desk, now.version)).status).toBe(404)
    })

    it('PT-1: gives it a new owner from today; its visits keep the client they were for', async () => {
      const who = await registered()
      const visitId = await startVisit(who)
      const heir = newClient({ firstName: 'Rauf', lastName: 'Kərimov' })
      const path = `/patients/${who.patientId}/owners/${uuidv7()}`
      const change = { client: heir, insteadOf: who.clientId }
      expect((await put(path, change)).status).toBe(200)
      expect((await put(path, change)).status).toBe(200)

      const page = await record(who.patientId)
      expect(page.owner).toMatchObject({ id: heir.id, lastName: 'Kərimov', from: dateInBaku(0) })
      // The first owner had it for no day: a mistake put right, kept in the table and left out of the page.
      expect(page.earlierOwners).toEqual([])
      const visit = (await (await practice.request(vet, `/visits/${visitId}`)).json()) as Visit
      expect(visit.owner.id).toBe(who.clientId)
      // Somebody who read the earlier owner is told, and so is one who picks the owner there already is.
      expect((await put(`/patients/${who.patientId}/owners/${uuidv7()}`, change)).status).toBe(409)
      const same = await put(`/patients/${who.patientId}/owners/${uuidv7()}`, {
        client: { type: 'existing', id: heir.id },
        insteadOf: heir.id,
      })
      expect(await same.json()).toMatchObject({ status: 409, errors: [{ code: 'same' }] })
    })

    it('PT-1: says since when the owner has it, and from when to when the earlier one did', async () => {
      const { clientId } = await registered()
      // Theirs for a month, as no request can say: a patient imported with their owner.
      const schema = ident(practice.schema)
      const who = { clientId, patientId: uuidv7() }
      await migrator.query(
        `insert into ${schema}.patient (id, name, species_id, sex) values ($1, 'Topuş', $2, 'male')`,
        [who.patientId, idOf('dog')],
      )
      await migrator.query(
        `insert into ${schema}.ownership (id, patient_id, client_id, role, valid_from) values ($1, $2, $3, 'owner', $4)`,
        [uuidv7(), who.patientId, clientId, dateInBaku(-30)],
      )
      const change = { client: newClient(), insteadOf: who.clientId }
      expect((await put(`/patients/${who.patientId}/owners/${uuidv7()}`, change)).status).toBe(200)
      const page = await record(who.patientId)
      expect(page.owner).toMatchObject({ id: change.client.id, from: dateInBaku(0) })
      expect(page.earlierOwners).toEqual([
        expect.objectContaining({ id: who.clientId, from: dateInBaku(-30), to: dateInBaku(0) }),
      ])
    })

    it('PT-1: what is booked and who waits go to the new owner, once; what is over stays', async () => {
      const who = await registered()
      const [coming, missed] = [await book(who), await book(who)]
      const { version } = await appointment(missed)
      expect(
        (
          await practice.request(desk, `/appointments/${missed}/cancel`, {
            method: 'POST',
            headers: { 'if-match': `"${version}"` },
          })
        ).status,
      ).toBe(200)
      const waiting = { ...existing(who), kind: 'walk_in', veterinarianId: null, reason: '' }
      const arrivalId = uuidv7()
      expect((await put(`/arrivals/${arrivalId}`, waiting)).status).toBe(200)

      const path = `/patients/${who.patientId}/owners/${uuidv7()}`
      const change = { client: newClient(), insteadOf: who.clientId }
      expect((await put(path, change)).status).toBe(200)
      expect((await appointment(coming)).client.id).toBe(change.client.id)
      expect((await appointment(missed)).client.id).toBe(who.clientId)
      const queue = (await (await practice.request(desk, '/arrivals')).json()) as Queue
      expect(queue.arrivals.find(({ id }) => id === arrivalId)?.client.id).toBe(change.client.id)

      // A later owner is not undone by the earlier request, sent again.
      const third = { client: newClient(), insteadOf: change.client.id }
      expect((await put(`/patients/${who.patientId}/owners/${uuidv7()}`, third)).status).toBe(200)
      expect((await put(path, change)).status).toBe(200)
      expect((await appointment(coming)).client.id).toBe(third.client.id)
      expect((await post(`/arrivals/${arrivalId}/leave`)).status).toBe(200)
    })

    it('PT-1: whoever is booked or walks in as the owner changes goes to the new one, or is refused', async () => {
      for (let round = 0; round < 4; round += 1) {
        const who = await registered()
        const [appointmentId, arrivalId] = [uuidv7(), uuidv7()]
        hours += 1
        const change = { client: newClient(), insteadOf: who.clientId }
        const walkIn = { ...existing(who), kind: 'walk_in', veterinarianId: null, reason: '' }
        const [booking, arriving, given] = await Promise.all([
          tryToBook(who, appointmentId),
          put(`/arrivals/${arrivalId}`, walkIn),
          put(`/patients/${who.patientId}/owners/${uuidv7()}`, change),
        ])
        expect(given.status).toBe(200)
        expect([200, 409]).toContain(booking.status)
        expect([200, 409]).toContain(arriving.status)
        if (booking.ok) expect((await appointment(appointmentId)).client.id).toBe(change.client.id)
        const queue = (await (await practice.request(desk, '/arrivals')).json()) as Queue
        const waiting = queue.arrivals.find(({ id }) => id === arrivalId)
        expect(waiting?.client.id).toBe(arriving.ok ? change.client.id : undefined)
      }
    })

    it('a new owner’s details corrected after a try that was saved are not lost in silence', async () => {
      const who = await registered()
      const path = `/patients/${who.patientId}/owners/${uuidv7()}`
      const client = newClient({ lastName: 'Kərimov' })
      expect((await put(path, { client, insteadOf: who.clientId })).status).toBe(200)
      expect((await put(path, { client: { ...client, lastName: 'Kərimova' }, insteadOf: who.clientId })).status).toBe(
        409,
      )
    })

    it('PT-4: nobody books, checks in or sees a dead patient; what was booked stays to be cancelled', async () => {
      const who = await registered()
      const [visitDue, houseCall] = [await book(who), await book(who, 'House call')]
      const { version } = await record(who.patientId)
      expect((await put(`/patients/${who.patientId}/life`, { deceasedOn: dateInBaku(0) }, desk, version)).status).toBe(
        200,
      )

      const refused = { status: 409, errors: [{ path: ['patient'], code: 'deceased' }] }
      hours += 1
      expect(await (await tryToBook(who)).json()).toMatchObject(refused)
      const walkIn = { ...existing(who), kind: 'walk_in', veterinarianId: null, reason: '' }
      expect(await (await put(`/arrivals/${uuidv7()}`, walkIn)).json()).toMatchObject(refused)
      expect(await (await put(`/arrivals/${uuidv7()}`, { appointmentId: visitDue })).json()).toMatchObject(refused)
      expect(await (await put(`/visits/${uuidv7()}`, existing(who), vet)).json()).toMatchObject(refused)
      expect((await put(`/visits/${uuidv7()}`, { appointmentId: houseCall }, vet)).status).toBe(409)
      expect((await appointment(visitDue)).status).toBe('unconfirmed')
    })

    it('PT-4: nobody dies before they are born', async () => {
      const { patientId } = await registered({ birthDate: dateInBaku(-10) })
      const life = `/patients/${patientId}/life`
      const early = await put(life, { deceasedOn: dateInBaku(-11) }, desk, 1)
      expect(await early.json()).toMatchObject({
        status: 400,
        errors: [{ path: ['deceasedOn'], code: 'before_birth' }],
      })
      expect((await put(life, { deceasedOn: dateInBaku(-10) }, desk, 1)).status).toBe(200)
      const late = await put(`/patients/${patientId}/details`, details({ birthDate: dateInBaku(-9) }), desk, 2)
      expect(await late.json()).toMatchObject({ status: 400, errors: [{ path: ['birthDate'], code: 'after_death' }] })
    })

    it('PT-4: a dead patient keeps its page, is not offered, and can be alive after all', async () => {
      const owner = newClient({ phone: '050 999 33 44' })
      const { patientId, clientId } = await registered({ name: 'Qoca' }, owner)
      const path = `/patients/${patientId}/life`
      const { version } = await record(patientId)
      expect((await put(path, { deceasedOn: dateInBaku(1) }, desk, version)).status).toBe(400)
      expect((await put(path, { deceasedOn: dateInBaku(-1) }, desk, version)).status).toBe(200)

      const dead = await record(patientId)
      expect(dead).toMatchObject({ lifeStatus: 'deceased', deceasedOn: dateInBaku(-1) })
      expect((await find('qoca')).patients).toMatchObject([{ id: patientId, lifeStatus: 'deceased' }])
      const offered = async () => {
        const lookup = await post('/clients/lookup', { phone: '050 999 33 44' })
        return ((await lookup.json()) as { clients: { patients: unknown[] }[] }).clients[0]?.patients
      }
      expect(await offered()).toEqual([])
      const client = (await (await practice.request(desk, `/clients/${clientId}`)).json()) as ClientRecord
      expect(client.patients).toMatchObject([{ id: patientId, lifeStatus: 'deceased', species: { en: 'Dog' } }])

      expect((await put(path, { deceasedOn: null }, desk, dead.version)).status).toBe(200)
      expect(await offered()).toHaveLength(1)
    })
  })

  describe('the client', () => {
    it('corrects the name, the language and the phone, which then finds them', async () => {
      const { clientId } = await registered({ name: 'Bobik' }, newClient({ phone: '050 111 22 33' }))
      const read = async () => (await (await practice.request(desk, `/clients/${clientId}`)).json()) as ClientRecord
      const { version } = await read()
      const change = { firstName: 'Aysel', lastName: 'Səmədova', phone: '055 444 55 66', preferredLanguage: 'ru' }
      expect((await put(`/clients/${clientId}/details`, change, desk, version)).status).toBe(200)
      expect((await put(`/clients/${clientId}/details`, change, desk, version)).status).toBe(412)
      expect(await read()).toMatchObject({ lastName: 'Səmədova', phone: '055 444 55 66', preferredLanguage: 'ru' })
      expect((await find('0554445566')).patients).toHaveLength(1)
      expect((await find('0501112233')).patients).toEqual([])
      expect((await practice.request(desk, `/clients/${uuidv7()}`)).status).toBe(404)
      expect((await put(`/clients/${uuidv7()}/details`, change, desk, 1)).status).toBe(404)
    })
  })
})
