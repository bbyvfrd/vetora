import type { Appointment, Appointments, NewAppointment, ScheduleSetup } from '@vetora/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from '../platform/db/migrator.js'
import {
  databaseTestsEnabled,
  resetTestDatabase,
  type TestDatabaseUrls,
  testDatabaseUrls,
} from '../platform/db/test-support.js'
import { uuidv7 } from '../platform/ids.js'
import { type ApiPractice, dateInBaku, type Login, provisionApiPractice, registerPatient } from '../test-support.js'

/** The Schedule through the API (#80; spec #79, stories 1 to 6; RS-1, RS-2, SC-1, ADR 0015), seam 2. */
describe.skipIf(!databaseTestsEnabled())('the Schedule (#80, seam 2)', () => {
  let urls: TestDatabaseUrls
  let practice: ApiPractice
  let desk: Login
  let vet: Login
  let colleague: Login
  let groomer: Login
  let reks: { clientId: string; patientId: string }
  let setup: ScheduleSetup

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    desk = await practice.addStaff('desk', ['receptionist'])
    vet = await practice.addStaff('vet', ['veterinarian'], { name: 'Leyla Həsənova' })
    colleague = await practice.addStaff('rauf', ['veterinarian'], { name: 'Rauf Kərimov' })
    groomer = await practice.addStaff('groom', ['groomer'])
    reks = await registerPatient(practice, desk)
    setup = await readSetup()
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
  })

  const readSetup = async () => (await (await practice.request(desk, '/schedule/setup')).json()) as ScheduleSetup
  const typeId = (name: string) => setup.types.find((type) => type.name.en === name)?.id as string
  /** Each test books days of its own. */
  let days = 0
  const freeDay = () => {
    days += 1
    return dateInBaku(days)
  }

  const plan = (over: Partial<NewAppointment> = {}): NewAppointment => ({
    ...reks,
    typeId: typeId('Vaccination'),
    veterinarianId: vet.userId,
    day: dateInBaku(1),
    time: '10:00',
    roomId: null,
    reason: '',
    notes: '',
    ...over,
  })
  const book = (body: NewAppointment, id = uuidv7(), login = desk) =>
    practice.request(login, `/appointments/${id}`, { method: 'PUT', body })
  const booked = async (over: Partial<NewAppointment>) => {
    const id = uuidv7()
    const response = await book(plan(over), id)
    expect(response.status).toBe(200)
    return id
  }
  const read = async (id: string) => (await (await practice.request(desk, `/appointments/${id}`)).json()) as Appointment
  const dayOf = async (day: string) =>
    ((await (await practice.request(desk, `/appointments?from=${day}&to=${day}`)).json()) as Appointments).appointments
  const act = async (id: string, act: 'confirm' | 'cancel' | 'no-show', version?: number) =>
    practice.request(desk, `/appointments/${id}/${act}`, {
      method: 'POST',
      headers: { 'if-match': `"${version ?? (await read(id)).version}"` },
    })
  const replan = async (id: string, body: Partial<NewAppointment>, version?: number) => {
    const { clientId: _client, patientId: _patient, ...rest } = plan(body)
    return practice.request(desk, `/appointments/${id}/plan`, {
      method: 'PUT',
      headers: { 'if-match': `"${version ?? (await read(id)).version}"` },
      body: rest,
    })
  }
  /** What a refusal says stands in the way: the status, and each field with its code. */
  const refusedFor = async (response: Response) => {
    const body = (await response.json()) as { errors?: { path: string[]; code: string }[] }
    return [response.status, ...(body.errors ?? []).map(({ path, code }) => `${path.join('.')} ${code}`)]
  }

  it('starts with six types, the vets and one room, for every role but the groomer', async () => {
    expect(setup.types.map((type) => [type.name.en, type.durationMinutes, type.needsRoom, type.houseCall])).toEqual([
      ['Consultation', 30, true, false],
      ['Follow-up visit', 15, true, false],
      ['Vaccination', 15, true, false],
      ['Procedure', 60, true, false],
      ['Surgery', 120, true, false],
      ['House call', 60, false, true],
    ])
    expect(setup.veterinarians.map((item) => item.displayName)).toEqual(['Leyla Həsənova', 'Rauf Kərimov'])
    expect(setup.rooms).toEqual([{ id: expect.any(String), name: '1', active: true }])
    expect((await practice.request(groomer, '/schedule/setup')).status).toBe(403)
    expect((await book(plan(), uuidv7(), groomer)).status).toBe(403)
  })

  it('books the vet and the first free room for as long as the type lasts, in the clinic’s clock, with no visit (RS-2, SC-1)', async () => {
    const day = freeDay()
    const id = uuidv7()
    const body = plan({ day, reason: ' Peyvənd vaxtıdır ', notes: 'Ramp' })
    const first = await book(body, id)
    expect([first.status, await first.json()]).toEqual([200, { id, version: 1 }])
    // The same request again changes nothing.
    expect(await (await book(body, id)).json()).toEqual({ id, version: 1 })
    expect(await read(id)).toMatchObject({
      status: 'unconfirmed',
      startsAt: `${day}T06:00:00.000Z`,
      endsAt: `${day}T06:15:00.000Z`,
      type: { name: { en: 'Vaccination' }, category: 2 },
      veterinarian: { id: vet.userId },
      room: { name: '1' },
      reason: 'Peyvənd vaxtıdır',
      notes: 'Ramp',
      patient: { id: reks.patientId, species: { en: 'Dog' } },
      client: { id: reks.clientId, phone: expect.any(String) },
      arrivalId: null,
      visitId: null,
    })
    expect(((await (await practice.request(desk, '/visits')).json()) as { visits: unknown[] }).visits).toEqual([])
    const other = await registerPatient(practice, desk)
    expect((await book(plan({ ...other, day: freeDay() }), id)).status).toBe(409)
    expect((await book(plan({ day: freeDay(), patientId: other.patientId }))).status).toBe(409)
  })

  it('names the vet or the room that is taken, and what is past or not offered (RS-1)', async () => {
    const day = freeDay()
    await booked({ day, typeId: typeId('Consultation') })
    const at = (over: Partial<NewAppointment>) => book(plan({ day, time: '10:15', ...over })).then(refusedFor)
    expect(await at({})).toEqual([409, 'veterinarianId taken'])
    const roomId = setup.rooms[0]?.id as string
    expect(await at({ veterinarianId: colleague.userId, roomId })).toEqual([409, 'roomId taken'])
    expect(await at({ veterinarianId: colleague.userId })).toEqual([409, 'roomId none_free'])
    expect(await at({ veterinarianId: desk.userId })).toEqual([409, 'veterinarianId not_offered'])
    expect(await at({ time: '12:00', roomId: uuidv7() })).toEqual([409, 'roomId not_offered'])
    expect(await at({ typeId: uuidv7() })).toEqual([409, 'typeId not_offered'])
    expect(await at({ day: dateInBaku(-1) })).toEqual([409, 'day past'])
    // The moment the first ends the next begins; a house call needs the vet alone.
    expect((await book(plan({ day, time: '10:30' }))).status).toBe(200)
    const houseCall = plan({ day, veterinarianId: colleague.userId, typeId: typeId('House call') })
    expect((await book(houseCall)).status).toBe(200)
  })

  it('lets one of two bookings of the same hour through', async () => {
    const day = freeDay()
    const statuses = (await Promise.all([book(plan({ day })), book(plan({ day }))])).map(({ status }) => status)
    expect(statuses.sort()).toEqual([200, 409])
    expect(await dayOf(day)).toHaveLength(1)
  })

  it('answers the same request again as the first time, at the same moment too, and refuses the id for another plan', async () => {
    const [id, body] = [uuidv7(), plan({ day: freeDay(), reason: 'Peyvənd' })]
    const both = await Promise.all([book(body, id), book(body, id)])
    expect(both.map(({ status }) => status)).toEqual([200, 200])
    // The first answer was lost and the person chose another hour: what is booked is not what they ask for.
    for (const other of [{ time: '15:00' }, { reason: 'Yemir' }, { veterinarianId: colleague.userId }]) {
      expect(await refusedFor(await book({ ...body, ...other }, id))).toEqual([409])
    }
    expect((await book({ ...body, roomId: setup.rooms[0]?.id ?? null }, id)).status).toBe(200)
    expect(await read(id)).toMatchObject({ reason: 'Peyvənd', version: 1 })
  })

  it('reschedules, keeping the status, and frees the old hour; a stale version answers 412', async () => {
    const day = freeDay()
    const id = await booked({ day })
    expect((await act(id, 'confirm')).status).toBe(200)
    expect((await replan(id, { day, time: '11:00', typeId: typeId('Consultation') })).status).toBe(200)
    expect(await read(id)).toMatchObject({
      status: 'confirmed',
      startsAt: `${day}T07:00:00.000Z`,
      endsAt: `${day}T07:30:00.000Z`,
    })
    await booked({ day })
    expect(await refusedFor(await replan(id, { day }))).toEqual([409, 'veterinarianId taken'])
    // Refused, so it stands where it stood.
    expect((await read(id)).startsAt).toBe(`${day}T07:00:00.000Z`)
    expect((await replan(id, { day, time: '15:00' }, 1)).status).toBe(412)
    // Moved within its own time: it does not stand in its own way.
    expect((await replan(id, { day, time: '11:10', typeId: typeId('Consultation') })).status).toBe(200)
  })

  it('cancels, which frees the hour and leaves the day; a no-show only once its time has come', async () => {
    const day = freeDay()
    const id = await booked({ day })
    expect((await act(id, 'no-show')).status).toBe(409)
    expect((await act(id, 'cancel')).status).toBe(200)
    expect(await dayOf(day)).toEqual([])
    expect((await act(id, 'confirm')).status).toBe(409)
    expect((await replan(id, { day })).status).toBe(409)
    await booked({ day })

    const today = await booked({ day: dateInBaku(0), time: '00:00' })
    expect((await act(today, 'no-show')).status).toBe(200)
    const [missed] = await dayOf(dateInBaku(0))
    // The vet it was with still says so, although the hour is free.
    expect(missed).toMatchObject({ id: today, status: 'no_show', veterinarian: { id: vet.userId } })
    await booked({ day: dateInBaku(0), time: '00:00' })
    expect((await practice.request(desk, `/appointments/${uuidv7()}`)).status).toBe(404)
  })

  it('lets the manager name rooms and change a type, and leaves what is booked as it was (RS-2)', async () => {
    const day = freeDay()
    const id = await booked({ day, typeId: typeId('Procedure') })
    const save = (path: string, body: unknown, login = practice.manager) =>
      practice.request(login, `/schedule/${path}`, { method: 'PUT', body })
    const roomId = uuidv7()
    expect((await save(`rooms/${roomId}`, { name: 'Cərrahiyyə', active: true }, desk)).status).toBe(403)
    expect((await save(`rooms/${roomId}`, { name: 'Cərrahiyyə', active: true })).status).toBe(200)
    expect(await refusedFor(await save(`rooms/${uuidv7()}`, { name: 'cərrahiyyə', active: true }))).toEqual([
      409,
      'name name_taken',
    ])
    // Two rooms now, so two vets have one each at the same hour, asked for at the same moment or not (RS-1).
    for (let round = 0; round < 5; round += 1) {
      const on = freeDay()
      const both = await Promise.all([vet, colleague].map((who) => book(plan({ day: on, veterinarianId: who.userId }))))
      expect(both.map(({ status }) => status)).toEqual([200, 200])
      expect(new Set((await dayOf(on)).map(({ room }) => room?.id)).size).toBe(2)
      // One room for both: one of them is told.
      const clash = await Promise.all(
        [vet, colleague].map((who) => book(plan({ day: on, time: '12:00', veterinarianId: who.userId, roomId }))),
      )
      expect((await Promise.all(clash.map(refusedFor))).map(String).sort()).toEqual(['200', '409,roomId taken'])
    }
    expect((await save(`rooms/${roomId}`, { name: 'Cərrahiyyə', active: false })).status).toBe(200)

    const change = { durationMinutes: 90, needsRoom: false, active: true }
    expect((await save(`types/${typeId('Procedure')}`, change)).status).toBe(200)
    // Only its words change: it keeps the length and the room it was booked with.
    expect((await replan(id, { day, typeId: typeId('Procedure'), notes: 'Ac gəlsin' })).status).toBe(200)
    expect(await read(id)).toMatchObject({ endsAt: `${day}T07:00:00.000Z`, room: { name: '1' }, notes: 'Ac gəlsin' })
    expect((await replan(id, { day, time: '12:00', typeId: typeId('Procedure') })).status).toBe(200)
    expect(await read(id)).toMatchObject({ endsAt: `${day}T09:30:00.000Z`, room: null })
    expect((await save(`types/${typeId('House call')}`, { ...change, needsRoom: true })).status).toBe(409)
    expect((await save(`types/${typeId('Procedure')}`, { ...change, active: false })).status).toBe(200)
    expect(await refusedFor(await book(plan({ day: freeDay(), typeId: typeId('Procedure') })))).toEqual([
      409,
      'typeId not_offered',
    ])
  })
})
