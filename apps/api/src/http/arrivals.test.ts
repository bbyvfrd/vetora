import type { Appointment, NewAppointment, Queue, ScheduleSetup, Visit, VisitsToday } from '@vetora/contracts'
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
import { stopListening } from '../platform/live.js'
import {
  type ApiPractice,
  call,
  dateInBaku,
  type Login,
  provisionApiPractice,
  registerPatient,
} from '../test-support.js'

/** The Queue and the visits that start from it, and live updates (#81; spec #79, stories 7 to 13; SC-1, ADR 0015), seam 2. */
describe.skipIf(!databaseTestsEnabled())('the Queue (#81, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  let desk: Login
  let vet: Login
  let colleague: Login
  let setup: ScheduleSetup

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'arrivals.test')
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    desk = await practice.addStaff('desk', ['receptionist'])
    vet = await practice.addStaff('vet', ['veterinarian'], { name: 'Leyla Həsənova' })
    colleague = await practice.addStaff('rauf', ['veterinarian'], { name: 'Rauf Kərimov' })
    setup = (await (await practice.request(desk, '/schedule/setup')).json()) as ScheduleSetup
  }, 60_000)

  afterAll(async () => {
    await stopListening()
    await practice?.drop()
    await migrator?.end()
  })

  type Who = { clientId: string; patientId: string }
  const existing = ({ clientId, patientId }: Who) => ({
    client: { type: 'existing', id: clientId },
    patient: { type: 'existing', id: patientId },
  })
  const put = (path: string, body: unknown, login = desk) => practice.request(login, path, { method: 'PUT', body })
  const post = (path: string, version?: number, login = desk) =>
    practice.request(login, path, {
      method: 'POST',
      headers: version ? { 'if-match': `"${version}"` } : undefined,
    })
  const queue = async () => ((await (await practice.request(desk, '/arrivals')).json()) as Queue).arrivals
  const appointment = async (id: string) =>
    (await (await practice.request(desk, `/appointments/${id}`)).json()) as Appointment
  const visit = async (id: string) => (await (await practice.request(vet, `/visits/${id}`)).json()) as Visit

  let hours = 0
  /** An appointment of today, at an hour of its own, for a client and patient of its own. */
  async function booked(over: Partial<NewAppointment> & { type?: string } = {}) {
    const { type = 'Consultation', ...plan } = over
    const who = await registerPatient(practice, desk)
    const id = uuidv7()
    hours += 1
    const response = await put(`/appointments/${id}`, {
      ...who,
      typeId: setup.types.find((item) => item.name.en === type)?.id,
      veterinarianId: vet.userId,
      day: dateInBaku(0),
      time: `${String(hours).padStart(2, '0')}:00`,
      roomId: null,
      reason: 'Yemir',
      notes: '',
      ...plan,
    })
    expect(response.status).toBe(200)
    return { ...who, id }
  }

  /** Check somebody in with no appointment; the arrival's id. */
  async function arrived(over: Record<string, unknown> = {}, who?: Who) {
    const id = uuidv7()
    const body = {
      ...existing(who ?? (await registerPatient(practice, desk))),
      kind: 'walk_in',
      veterinarianId: null,
      reason: '',
      ...over,
    }
    expect((await put(`/arrivals/${id}`, body)).status).toBe(200)
    return id
  }
  const leaveAll = async () => {
    for (const { id } of await queue()) expect((await post(`/arrivals/${id}/leave`)).status).toBe(200)
  }

  it('shows who waits, for whom and since when, emergencies first and then as they came', async () => {
    const reks = await booked()
    const bookedArrival = uuidv7()
    expect((await put(`/arrivals/${bookedArrival}`, { appointmentId: reks.id })).status).toBe(200)
    // The same request again changes nothing.
    expect((await put(`/arrivals/${bookedArrival}`, { appointmentId: reks.id })).status).toBe(200)
    const walkIn = await arrived({ veterinarianId: colleague.userId, reason: 'Axsayır' })
    const emergency = await arrived({ kind: 'emergency', reason: 'Maşın vurub' })
    expect(await queue()).toEqual([
      expect.objectContaining({
        id: emergency,
        kind: 'emergency',
        veterinarian: null,
        reason: 'Maşın vurub',
        appointment: null,
      }),
      expect.objectContaining({
        id: bookedArrival,
        kind: 'booked',
        patient: { id: reks.patientId, name: expect.any(String), alerts: [] },
        veterinarian: { id: vet.userId, displayName: 'Leyla Həsənova' },
        reason: 'Yemir',
        appointment: expect.objectContaining({ id: reks.id }),
        weightKg: null,
      }),
      expect.objectContaining({
        id: walkIn,
        kind: 'walk_in',
        veterinarian: { id: colleague.userId, displayName: 'Rauf Kərimov' },
        reason: 'Axsayır',
        arrivedAt: expect.any(String),
      }),
    ])
    expect(await appointment(reks.id)).toMatchObject({ status: 'waiting', arrivalId: bookedArrival })
    // Nobody arrives twice for one appointment, and somebody who is here is not cancelled.
    expect((await put(`/arrivals/${uuidv7()}`, { appointmentId: reks.id })).status).toBe(409)
    const { version } = await appointment(reks.id)
    expect((await post(`/appointments/${reks.id}/cancel`, version)).status).toBe(409)
    await leaveAll()
  })

  it('takes a visit through its arrival and its appointment, with the reason and the weight already in it', async () => {
    const reks = await booked()
    const arrivalId = uuidv7()
    await put(`/arrivals/${arrivalId}`, { appointmentId: reks.id })
    const weigh = (value: number, id = uuidv7()) =>
      put(`/arrivals/${arrivalId}/weights/${id}`, { kind: 'weight', value, unit: 'kg' })
    expect((await weigh(12)).status).toBe(200)
    expect((await weigh(12.5)).status).toBe(200)
    expect((await queue()).find(({ id }) => id === arrivalId)?.weightKg).toBe(12.5)

    const visitId = uuidv7()
    expect((await put(`/visits/${visitId}`, { arrivalId }, desk)).status).toBe(403)
    const started = await put(`/visits/${visitId}`, { arrivalId }, vet)
    expect([started.status, await started.json()]).toEqual([
      200,
      { visitId, clientId: reks.clientId, patientId: reks.patientId },
    ])
    expect((await put(`/visits/${visitId}`, { arrivalId }, vet)).status).toBe(200)
    expect((await put(`/visits/${uuidv7()}`, { arrivalId }, vet)).status).toBe(409)
    expect((await visit(visitId)).note.reasonForVisit).toBe('Yemir')
    expect(await queue()).toEqual([])
    expect(await appointment(reks.id)).toMatchObject({ status: 'in_progress', visitId })

    const readings = await practice.request(vet, `/visits/${visitId}/observations`)
    expect(await readings.json()).toMatchObject({ observations: [{ value: 12 }, { value: 12.5 }] })
    // The visit's own weight, not the one from before it.
    const before = await practice.request(vet, `/patients/${reks.patientId}/last-weight?excludingVisit=${visitId}`)
    expect(await before.json()).toEqual({ lastWeight: null })
    const last = await practice.request(vet, `/patients/${reks.patientId}/last-weight`)
    expect(await last.json()).toMatchObject({ lastWeight: { value: 12.5 } })
    // Whoever is with the vet is weighed at the visit.
    expect((await weigh(13)).status).toBe(404)
    expect((await post(`/arrivals/${arrivalId}/leave`)).status).toBe(409)

    // Cancelled, they wait again; started again and completed, both are done.
    expect((await post(`/visits/${visitId}/cancel`, 1, vet)).status).toBe(200)
    expect(await appointment(reks.id)).toMatchObject({ status: 'waiting', visitId: null })
    expect((await queue()).map(({ id }) => id)).toEqual([arrivalId])
    const second = uuidv7()
    expect((await put(`/visits/${second}`, { arrivalId }, colleague)).status).toBe(200)
    expect((await post(`/visits/${second}/complete`, 1, colleague)).status).toBe(200)
    expect(await appointment(reks.id)).toMatchObject({ status: 'completed', visitId: second })
    const { rows } = await migrator.query(`select status from ${ident(practice.schema)}.arrival where id = $1`, [
      arrivalId,
    ])
    expect(rows).toEqual([{ status: 'done' }])
  })

  it('takes a walk-in with no appointment to a visit, and a no-show has an appointment and no visit (SC-1)', async () => {
    const arrivalId = await arrived({ reason: 'Öskürür' })
    const visitId = uuidv7()
    expect((await put(`/visits/${visitId}`, { arrivalId }, vet)).status).toBe(200)
    expect((await visit(visitId)).note.reasonForVisit).toBe('Öskürür')

    const missed = await booked({ time: '00:15' })
    const { version } = await appointment(missed.id)
    expect((await post(`/appointments/${missed.id}/no-show`, version)).status).toBe(200)
    expect((await put(`/arrivals/${uuidv7()}`, { appointmentId: missed.id })).status).toBe(409)
    const { visits } = (await (await practice.request(vet, '/visits')).json()) as VisitsToday
    expect(visits.some(({ patient }) => patient.id === missed.patientId)).toBe(false)
  })

  it('writes the arrival of a client who goes straight in, once, and puts nobody in the Queue when it was a mistake', async () => {
    const who = await registerPatient(practice, desk)
    const visitId = uuidv7()
    const both = await Promise.all([1, 2].map(() => put(`/visits/${visitId}`, existing(who), vet)))
    expect(both.map(({ status }) => status)).toEqual([200, 200])
    const arrivals = async () =>
      (
        await migrator.query<{ status: string; kind: string }>(
          `select status, kind from ${ident(practice.schema)}.arrival where patient_id = $1 and status <> 'left'`,
          [who.patientId],
        )
      ).rows
    expect(await arrivals()).toEqual([{ status: 'in_room', kind: 'walk_in' }])
    expect((await post(`/visits/${visitId}/cancel`, 1, vet)).status).toBe(200)
    expect(await arrivals()).toEqual([])
    expect(await queue()).toEqual([])

    // Somebody who waits already is taken out of the Queue, not written down twice.
    const waiting = await arrived({ reason: 'Qaşınır' }, who)
    const second = uuidv7()
    expect((await put(`/visits/${second}`, existing(who), vet)).status).toBe(200)
    expect((await visit(second)).note.reasonForVisit).toBe('Qaşınır')
    expect((await arrivals()).length).toBe(1)
    expect((await queue()).some(({ id }) => id === waiting)).toBe(false)
  })

  it('starts at once as they came and with why, whoever waits already included', async () => {
    const who = await registerPatient(practice, desk)
    const said = { ...existing(who), kind: 'emergency', reason: 'Zəhərlənib' }
    const first = uuidv7()
    expect((await put(`/visits/${first}`, said, vet)).status).toBe(200)
    expect((await visit(first)).note.reasonForVisit).toBe('Zəhərlənib')
    const { rows } = await migrator.query(
      `select kind, status from ${ident(practice.schema)}.arrival where patient_id = $1`,
      [who.patientId],
    )
    expect(rows).toEqual([{ kind: 'emergency', status: 'in_room' }])
    const reks = await booked({ reason: 'Yemir' })
    expect((await put(`/arrivals/${uuidv7()}`, { appointmentId: reks.id })).status).toBe(200)
    const second = uuidv7()
    expect((await put(`/visits/${second}`, { ...existing(reks), reason: 'Qusur' }, vet)).status).toBe(200)
    expect((await visit(second)).note.reasonForVisit).toBe('Qusur')
    expect(await appointment(reks.id)).toMatchObject({ status: 'in_progress', visitId: second })
  })

  it('checks somebody in once: the same request again, at the same moment too, and no patient twice', async () => {
    const who = await registerPatient(practice, desk)
    const [id, body] = [uuidv7(), { ...existing(who), kind: 'walk_in', veterinarianId: null, reason: '' }]
    const both = await Promise.all([1, 2].map(() => put(`/arrivals/${id}`, body)))
    expect(both.map(({ status }) => status)).toEqual([200, 200])
    // The first answer was lost and they were made an emergency: what is in the Queue is not what is asked for.
    expect((await put(`/arrivals/${id}`, { ...body, kind: 'emergency' })).status).toBe(409)
    const again = await put(`/arrivals/${uuidv7()}`, body)
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ errors: [{ path: ['patient'], code: 'waiting' }] })
    const later = await booked({ clientId: who.clientId, patientId: who.patientId })
    expect(await (await put(`/arrivals/${uuidv7()}`, { appointmentId: later.id })).json()).toMatchObject({
      errors: [{ code: 'waiting' }],
    })
    expect((await queue()).filter(({ patient }) => patient.id === who.patientId)).toHaveLength(1)
    await leaveAll()
  })

  it('keeps an appointment to its own day, and in the Queue whoever was left there yesterday', async () => {
    const tomorrow = await booked({ day: dateInBaku(1) })
    expect((await put(`/arrivals/${uuidv7()}`, { appointmentId: tomorrow.id })).status).toBe(409)
    const call = await booked({ day: dateInBaku(1), type: 'House call', veterinarianId: colleague.userId })
    expect((await put(`/visits/${uuidv7()}`, { appointmentId: call.id }, vet)).status).toBe(409)

    const forgotten = await arrived()
    await migrator.query(`select set_config('app.migration', 'arrivals.test', false)`)
    await migrator.query(
      `update ${ident(practice.schema)}.arrival set arrived_at = arrived_at - interval '1 day' where id = $1`,
      [forgotten],
    )
    expect((await queue()).map(({ id }) => id)).toEqual([forgotten])
    await leaveAll()
    expect(await queue()).toEqual([])
  })

  it('starts a house call from its appointment, for which nobody arrives, and puts it back when it is cancelled', async () => {
    const call = await booked({ type: 'House call' })
    expect((await put(`/arrivals/${uuidv7()}`, { appointmentId: call.id })).status).toBe(409)
    const visitId = uuidv7()
    expect((await put(`/visits/${visitId}`, { appointmentId: call.id }, vet)).status).toBe(200)
    expect((await put(`/visits/${visitId}`, { appointmentId: call.id }, vet)).status).toBe(200)
    expect(await appointment(call.id)).toMatchObject({ status: 'in_progress', visitId, arrivalId: null })
    expect((await post(`/visits/${visitId}/cancel`, 1, vet)).status).toBe(200)
    expect((await appointment(call.id)).status).toBe('confirmed')
    // Anybody else's visit starts once they are here.
    const consultation = await booked()
    expect((await put(`/visits/${uuidv7()}`, { appointmentId: consultation.id }, vet)).status).toBe(409)
  })

  it('confirms the appointment again of somebody who left, who may come back', async () => {
    const reks = await booked()
    const arrivalId = uuidv7()
    await put(`/arrivals/${arrivalId}`, { appointmentId: reks.id })
    expect((await post(`/arrivals/${arrivalId}/leave`)).status).toBe(200)
    expect((await post(`/arrivals/${arrivalId}/leave`)).status).toBe(200)
    expect(await appointment(reks.id)).toMatchObject({ status: 'confirmed', arrivalId: null })
    expect(await queue()).toEqual([])
    const gone = await put(`/arrivals/${arrivalId}/weights/${uuidv7()}`, { kind: 'weight', value: 5, unit: 'kg' })
    expect(gone.status).toBe(404)
    expect((await put(`/arrivals/${uuidv7()}`, { appointmentId: reks.id })).status).toBe(200)
    await leaveAll()
    expect((await post(`/arrivals/${uuidv7()}/leave`)).status).toBe(404)
  })

  describe('live updates (spec 0001)', () => {
    const open = (login: Login | undefined, practiceId = practice.practiceId) =>
      call(`/api/p/${practiceId}/events`, { cookie: login?.cookie })

    it('says which topic changed as it changes, to whoever may see the Schedule, and never another clinic’s', async () => {
      const groomer = await practice.addStaff('groom', ['groomer'])
      expect((await open(undefined)).status).toBe(401)
      expect((await open(groomer)).status).toBe(403)
      const other = await provisionApiPractice(urls, { name: 'Beta Vet' })
      try {
        expect((await open(vet, other.practiceId)).status).toBe(403)
        const [ours, theirs] = await Promise.all([open(vet), open(other.manager, other.practiceId)])
        expect(ours.headers.get('content-type')).toContain('text/event-stream')
        const heard = { ours: '', theirs: '' }
        const follow = async (response: Response, side: keyof typeof heard) => {
          const text = new TextDecoder()
          for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
            heard[side] += text.decode(chunk)
          }
        }
        const ends = [follow(ours, 'ours'), follow(theirs, 'theirs')]
        const arrivalId = await arrived()
        await expect.poll(() => heard.ours).toContain('event: change\ndata: schedule\n\n')
        // The Queue shows the weight, so it hears of it too.
        heard.ours = ''
        await put(`/arrivals/${arrivalId}/weights/${uuidv7()}`, { kind: 'weight', value: 5, unit: 'kg' })
        await expect.poll(() => heard.ours).toContain('event: change\ndata: schedule\n\n')
        await put(`/visits/${uuidv7()}`, { arrivalId }, vet)
        await expect.poll(() => heard.ours).toContain('event: change\ndata: visits\n\n')
        expect(heard.theirs).toBe(': open\n\n')
        // The connection behind them lost, both end, and the browser asks for the next one.
        const app = await connectTestClient(urls.app, 'arrivals.test app')
        await app.query(
          "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'vetora-api-listen' and datname = current_database()",
        )
        await app.end()
        await Promise.all(ends)
        const again = await open(vet)
        expect(again.status).toBe(200)
        await again.body?.cancel()
      } finally {
        await other.drop()
      }
    }, 20_000)
  })
})
