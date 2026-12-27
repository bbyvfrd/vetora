import type {
  Appointment,
  DueList,
  DueMark,
  NewAppointment,
  PatientPreventive,
  ScheduleSetup,
  StaffRole,
  Visit,
  VisitRecheck,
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
import { type ApiPractice, dateInBaku, type Login, provisionApiPractice, startVisit } from '../test-support.js'

/**
 * The due list through the API (#93; spec #90, stories 7 to 10; ADR 0017; PT-1, PT-4), seam 2: what is due with whom to
 * call, what somebody said of it, an item that stands as its appointment does, and the recheck a visit asks for.
 */
describe.skipIf(!databaseTestsEnabled())('the due list (#93, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  const logins = {} as Record<Exclude<StaffRole, 'manager'>, Login>
  let vet: Login
  let desk: Login
  let dog: string
  let setup: ScheduleSetup

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'due.test')
    await migrator.query("select set_config('app.migration', 'due.test', false)")
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    for (const role of ['veterinarian', 'assistant', 'receptionist', 'groomer'] as const) {
      logins[role] = await practice.addStaff(role, [role])
    }
    vet = logins.veterinarian
    desk = logins.receptionist
    const { species } = await read<{ species: { id: string; code: string }[] }>('/species')
    dog = species.find(({ code }) => code === 'dog')?.id as string
    setup = await read<ScheduleSetup>('/schedule/setup')
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  const read = async <T>(path: string, login = desk) => {
    const response = await practice.request(login, path)
    expect(response.status, path).toBe(200)
    return (await response.json()) as T
  }
  const send = (method: 'PUT' | 'POST', path: string, body?: unknown, { login = desk, version = 0 } = {}) =>
    practice.request(login, path, { method, body, ...(version ? { headers: { 'if-match': `"${version}"` } } : {}) })
  type Visited = Awaited<ReturnType<typeof startVisit>>
  const visited = () => startVisit(practice, vet, dog)
  const preventive = (patientId: string) => read<PatientPreventive>(`/patients/${patientId}/preventive`)
  /** What is due for one patient on the list from `from` days on until `until` days from today. */
  const listed = async (patientId: string, from = -90, until = 30) =>
    (await read<DueList>(`/due?from=${dateInBaku(from)}&until=${dateInBaku(until)}`)).items.filter(
      ({ patient }) => patient.id === patientId,
    )
  const only = async (patientId: string) => {
    const items = await listed(patientId)
    expect(items).toHaveLength(1)
    return items[0] as DueList['items'][number]
  }
  /** Something given elsewhere a year ago, the next one due so many days from today. */
  const due = async (patientId: string, days: number, name = 'Rabies') => {
    const protocolId = (await preventive(patientId)).protocols.find((item) => item.name.en === name)?.id
    const recorded = await send('PUT', `/patients/${patientId}/preventive/${uuidv7()}`, {
      protocolId,
      givenOn: dateInBaku(-365),
      nextDueOn: dateInBaku(days),
      product: '',
      batchNumber: '',
    })
    expect(recorded.status).toBe(200)
  }
  const mark = (id: string, version: number, body: DueMark, login = desk) =>
    send('PUT', `/due/${id}`, body, { version, login })

  let bookedDays = 0
  /** Book an appointment, each on a day of its own, for what the patient is due for. */
  const book = async (visit: Visited, dueItemId?: string, over: Partial<NewAppointment> = {}) => {
    bookedDays += 1
    const id = uuidv7()
    const plan: NewAppointment = {
      clientId: visit.clientId,
      patientId: visit.patientId,
      typeId: setup.types.find((type) => type.name.en === 'Vaccination')?.id as string,
      veterinarianId: vet.userId,
      day: dateInBaku(bookedDays),
      time: '10:00',
      roomId: null,
      reason: '',
      notes: '',
      dueItemId,
      ...over,
    }
    return { id, plan, response: await send('PUT', `/appointments/${id}`, plan) }
  }
  const act = async (id: string, name: string) => {
    const { version } = await read<Appointment>(`/appointments/${id}`)
    const done = await send('POST', `/appointments/${id}/${name}`, undefined, { version })
    expect(done.status).toBe(200)
  }
  /** The appointment's visit, started from its arrival and completed. */
  const seen = async (appointmentId: string) => {
    const [arrivalId, visitId] = [uuidv7(), uuidv7()]
    expect((await send('PUT', `/arrivals/${arrivalId}`, { appointmentId })).status).toBe(200)
    expect((await send('PUT', `/visits/${visitId}`, { arrivalId }, { login: vet })).status).toBe(200)
    const note = { anamnesis: '', examination: '', diagnosis: '', treatment: '', recommendations: '' }
    const { version } = await read<Visit>(`/visits/${visitId}`)
    const saved = await send(
      'PUT',
      `/visits/${visitId}/note`,
      { reasonForVisit: 'x', ...note },
      { login: vet, version },
    )
    const { version: next } = (await saved.json()) as { version: number }
    const completed = await send('POST', `/visits/${visitId}/complete`, undefined, { login: vet, version: next })
    expect(completed.status).toBe(200)
  }

  it('PT-1, PT-4: holds what is due until the day asked for, by date, with the owner of today, without the dead', async () => {
    const [mestan, reks] = [await visited(), await visited()]
    await due(mestan.patientId, 20, 'Deworming')
    await due(mestan.patientId, -14)
    await due(reks.patientId, 3)
    const items = await listed(mestan.patientId)
    expect(items.map(({ protocol, dueOn }) => [protocol?.name.en, dueOn])).toEqual([
      ['Rabies', dateInBaku(-14)],
      ['Deworming', dateInBaku(20)],
    ])
    expect(items[0]).toMatchObject({
      status: 'due',
      recheck: null,
      handled: null,
      appointment: null,
      patient: { id: mestan.patientId, name: 'Şəkər', species: { en: 'Dog' } },
      client: { id: mestan.clientId, firstName: 'Aysel', phone: expect.stringContaining('+994 50') },
    })
    expect(await listed(mestan.patientId, -14, 19)).toHaveLength(1)
    expect(await listed(mestan.patientId, -13, 20)).toHaveLength(1)

    // A new owner from today is who is called.
    const s = ident(practice.schema)
    await migrator.query(`update ${s}.ownership set valid_to = $2 where patient_id = $1`, [
      mestan.patientId,
      dateInBaku(0),
    ])
    await migrator.query(
      `insert into ${s}.ownership (patient_id, client_id, role, valid_from) values ($1, $2, 'owner', $3)`,
      [mestan.patientId, reks.clientId, dateInBaku(0)],
    )
    expect((await listed(mestan.patientId))[0]?.client.id).toBe(reks.clientId)

    await migrator.query(`update ${s}.patient set life_status = 'deceased', deceased_on = $2 where id = $1`, [
      mestan.patientId,
      dateInBaku(0),
    ])
    expect(await listed(mestan.patientId)).toEqual([])
    expect(await listed(reks.patientId)).toHaveLength(1)
  })

  it('one marked says who and when; a stale mark is refused, and a finished one leaves the list', async () => {
    const { patientId } = await visited()
    await due(patientId, -3)
    const { id, version } = await only(patientId)
    const contacted = await mark(id, version, { status: 'contacted', note: ' Sabah zəng edəcək ' })
    expect(await contacted.json()).toEqual({ id, version: version + 1 })
    const handled = { by: { id: desk.userId, displayName: 'Staff receptionist' }, at: expect.any(String) }
    expect(await only(patientId)).toMatchObject({
      status: 'contacted',
      handled: { ...handled, note: 'Sabah zəng edəcək' },
    })
    expect((await preventive(patientId)).due).toMatchObject([{ id, status: 'contacted' }])
    expect((await mark(id, version, { status: 'declined', note: '' })).status).toBe(412)
    expect((await mark(id, version + 1, { status: 'declined', note: '' })).status).toBe(200)
    expect(await listed(patientId)).toEqual([])
    expect((await preventive(patientId)).due).toEqual([])
    expect((await mark(id, version + 2, { status: 'done', note: '' })).status).toBe(404)
    // Given again later, it is due again.
    await due(patientId, 10)
    expect(await only(patientId)).toMatchObject({ status: 'due', handled: null })
  })

  it('one booked is due again once its appointment is cancelled, missed, or over without it', async () => {
    const visit = await visited()
    await due(visit.patientId, -3)
    const { id } = await only(visit.patientId)
    const first = await book(visit, id)
    expect(first.response.status).toBe(200)
    // Again, it changes nothing.
    expect((await send('PUT', `/appointments/${first.id}`, first.plan)).status).toBe(200)
    const booked = await only(visit.patientId)
    expect(booked).toMatchObject({
      status: 'booked',
      appointment: { id: first.id, startsAt: expect.stringContaining(first.plan.day) },
      handled: { by: { id: desk.userId } },
    })
    expect((await mark(id, booked.version, { status: 'done', note: '' })).status).toBe(409)
    await act(first.id, 'cancel')
    expect(await only(visit.patientId)).toMatchObject({ status: 'due', appointment: null, version: booked.version })

    const missed = await book(visit, id, { day: dateInBaku(0), time: '00:00' })
    expect(await only(visit.patientId)).toMatchObject({ status: 'booked', appointment: { id: missed.id } })
    await act(missed.id, 'no-show')
    expect(await only(visit.patientId)).toMatchObject({ status: 'due' })
    const again = await only(visit.patientId)
    expect((await mark(id, again.version, { status: 'contacted', note: '' })).status).toBe(200)

    const over = await book(visit, id, { day: dateInBaku(0), time: '00:15' })
    await seen(over.id)
    expect(await only(visit.patientId)).toMatchObject({ status: 'due' })
  })

  it('books for what the patient is due for alone; one finished meanwhile stays so', async () => {
    const [mine, other] = [await visited(), await visited()]
    await due(mine.patientId, 5)
    const { id, version } = await only(mine.patientId)
    const refused = await book(other, id)
    expect(refused.response.status).toBe(409)
    // Nothing was booked.
    expect((await practice.request(desk, `/appointments/${refused.id}`)).status).toBe(404)
    expect((await book(mine, uuidv7())).response.status).toBe(409)
    expect((await mark(id, version, { status: 'declined', note: '' })).status).toBe(200)
    expect((await book(mine, id)).response.status).toBe(200)
    expect(await listed(mine.patientId)).toEqual([])
  })

  it('one whose appointment nobody was seen at is due again the day after, and once booked nobody books it again', async () => {
    const visit = await visited()
    await due(visit.patientId, -3)
    const { id, version } = await only(visit.patientId)
    expect((await mark(id, version, { status: 'contacted', note: 'Zəng edək' })).status).toBe(200)
    const tries = await Promise.all([book(visit, id), book(visit, id), book(visit, id)])
    expect(tries.map(({ response }) => response.status).sort()).toEqual([200, 409, 409])
    const refused = tries.filter(({ response }) => response.status === 409)
    expect(await refused[0]?.response.json()).toMatchObject({ errors: [{ path: ['dueItemId'], code: 'booked' }] })
    // Nothing was booked beside it.
    for (const one of refused) expect((await practice.request(desk, `/appointments/${one.id}`)).status).toBe(404)
    const kept = tries.find(({ response }) => response.status === 200)?.id as string
    // Whoever booked it did not say what was said on the phone before.
    expect(await only(visit.patientId)).toMatchObject({ appointment: { id: kept }, handled: { note: null } })

    const s = ident(practice.schema)
    const move = (days: number) =>
      migrator.query(
        `update ${s}.appointment set starts_at = $2::date + time '06:00', ends_at = $2::date + time '06:30' where id = $1`,
        [kept, dateInBaku(days)],
      )
    await migrator.query(`alter table ${s}.appointment disable trigger user`)
    await move(-1)
    expect(await only(visit.patientId)).toMatchObject({ status: 'due', appointment: null })
    await move(0)
    expect(await only(visit.patientId)).toMatchObject({ status: 'booked' })
    await move(-1)
    await migrator.query(`alter table ${s}.appointment enable trigger user`)
    expect((await book(visit, id)).response.status).toBe(200)
  })

  const ask = (
    visitId: string,
    recheck: { dueOn: string; reason: string } | null,
    { login = vet, version = 0 }: { login?: Login; version?: number } = {},
  ) => send('PUT', `/visits/${visitId}/recheck`, { recheck }, { login, version })
  const recheckOf = async (visitId: string) => (await read<VisitRecheck>(`/visits/${visitId}/recheck`)).recheck

  it('a visit asks for one recheck, changed, taken off, and done once the visit it led to is completed', async () => {
    const visit = await visited()
    expect(await recheckOf(visit.id)).toBeNull()
    const asked = { dueOn: dateInBaku(10), reason: 'Tikişlər' }
    const answers = await Promise.all([1, 2, 3].map(() => ask(visit.id, asked, { login: logins.assistant })))
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200])
    expect(await only(visit.patientId)).toMatchObject({
      protocol: null,
      recheck: { visitId: visit.id, reason: 'Tikişlər' },
      dueOn: asked.dueOn,
      status: 'due',
    })
    expect((await preventive(visit.patientId)).due).toMatchObject([{ protocol: null, recheck: { visitId: visit.id } }])
    // A change goes against what was read.
    const { version } = await only(visit.patientId)
    const later = { dueOn: dateInBaku(12), reason: '' }
    expect((await ask(visit.id, later)).status).toBe(412)
    expect((await ask(visit.id, later, { version })).status).toBe(200)
    expect((await ask(visit.id, null, { version })).status).toBe(412)
    expect(await recheckOf(visit.id)).toMatchObject({ dueOn: dateInBaku(12), recheck: { reason: null } })
    const past = await ask(visit.id, { dueOn: dateInBaku(-1), reason: '' }, { version: version + 1 })
    expect(past.status).toBe(400)
    expect(await past.json()).toMatchObject({ errors: [{ path: ['recheck', 'dueOn'], code: 'past' }] })
    expect((await ask(visit.id, null, { version: version + 1 })).status).toBe(200)
    expect((await ask(visit.id, null)).status).toBe(200)
    expect(await recheckOf(visit.id)).toBeNull()

    await ask(visit.id, asked)
    const { id } = await only(visit.patientId)
    const { id: appointmentId } = await book(visit, id, { day: dateInBaku(0), time: '00:30' })
    expect(await recheckOf(visit.id)).toMatchObject({ status: 'booked', appointment: { id: appointmentId } })
    await seen(appointmentId)
    expect(await listed(visit.patientId)).toEqual([])
    expect(await recheckOf(visit.id)).toBeNull()
    // Another is asked for, beside the one that took place.
    await ask(visit.id, asked)
    expect((await only(visit.patientId)).id).not.toBe(id)
    // Whoever still had the first on their screen books an appointment, and no more.
    expect((await book(visit, id)).response.status).toBe(200)
    expect(await only(visit.patientId)).toMatchObject({ status: 'due' })
  })

  it('PT-4: no recheck of the dead, nor of a visit that is cancelled', async () => {
    const [dead, wrong] = [await visited(), await visited()]
    const asked = { dueOn: dateInBaku(10), reason: '' }
    await ask(dead.id, asked)
    await ask(wrong.id, asked)
    const { version: deadVersion } = await only(dead.patientId)
    await migrator.query(
      `update ${ident(practice.schema)}.patient set life_status = 'deceased', deceased_on = $2 where id = $1`,
      [dead.patientId, dateInBaku(0)],
    )
    const refused = await ask(dead.id, { ...asked, reason: 'x' })
    expect([refused.status, await refused.json()]).toMatchObject([409, { errors: [{ code: 'deceased' }] }])
    expect(await recheckOf(dead.id)).toBeNull()
    expect((await ask(dead.id, null, { version: deadVersion })).status).toBe(200)

    const { version } = await read<Visit>(`/visits/${wrong.id}`)
    expect((await send('POST', `/visits/${wrong.id}/cancel`, undefined, { login: vet, version })).status).toBe(200)
    expect(await listed(wrong.patientId)).toEqual([])
    expect((await ask(wrong.id, asked)).status).toBe(404)
    expect((await practice.request(vet, `/visits/${wrong.id}/recheck`)).status).toBe(404)
  })

  it('is for whoever keeps the list; whoever writes the visit asks for a recheck; no days without end', async () => {
    const visit = await visited()
    await due(visit.patientId, 1)
    const { id, version } = await only(visit.patientId)
    const list = `/due?from=${dateInBaku(0)}&until=${dateInBaku(1)}`
    expect((await practice.request(logins.groomer, list)).status).toBe(403)
    expect((await mark(id, version, { status: 'done', note: '' }, logins.groomer)).status).toBe(403)
    expect((await ask(visit.id, null, { login: desk })).status).toBe(403)
    expect((await practice.request(logins.groomer, `/visits/${visit.id}/recheck`)).status).toBe(403)
    for (const [from, until] of [
      [0, -1],
      [-400, 0],
    ] as const) {
      const answer = await practice.request(desk, `/due?from=${dateInBaku(from)}&until=${dateInBaku(until)}`)
      expect(answer.status).toBe(400)
    }
  })
})
