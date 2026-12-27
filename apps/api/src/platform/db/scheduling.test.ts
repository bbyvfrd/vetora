import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { missingRowOf, ruleOf, violatedKeyOf } from './errors.js'
import { migrate } from './migrator.js'
import {
  asPractice,
  beginAsPractice,
  databaseTestsEnabled,
  provisionTestPractice,
  resetTestDatabase,
  type TestDatabaseUrls,
  type TestPractice,
  testDatabaseUrls,
} from './test-support.js'

/**
 * Bookings and arrivals (#80, #81; spec #79; RS-1, RS-2, SC-1, ADR 0015), seam 1: what the database itself guarantees,
 * through the practice role as a request writes, whatever the code does.
 */
describe.skipIf(!databaseTestsEnabled())('scheduling (#80, #81, seam 1)', () => {
  let urls: TestDatabaseUrls
  let migrator: pg.Client
  /** vetora_app on vetora_test: what a request sees. */
  let app: pg.Client
  /** A second vetora_app connection: the other side of the race. */
  let app2: pg.Client
  let practice: TestPractice
  let schema: string
  let here: string
  let elsewhere: string
  let clientId: string
  let patientId: string
  /** The manager, booked as a vet: what a claim needs is a staff member. */
  let vet: string
  let room: string
  const types: Record<string, { id: string; minutes: number }> = {}

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = new pg.Client({ connectionString: urls.migrator, application_name: 'scheduling.test' })
    await migrator.connect()
    await migrator.query("select set_config('app.migration', 'scheduling.test', false)")
    app = new pg.Client({ connectionString: urls.app, application_name: 'scheduling.test app' })
    await app.connect()
    app2 = new pg.Client({ connectionString: urls.app, application_name: 'scheduling.test app 2' })
    await app2.connect()
    practice = await provisionTestPractice(urls)
    schema = pg.escapeIdentifier(practice.schema)
    const { rows } = await migrator.query<{ id: string; name_en: string; duration_min: number }>(
      `select id, name_en, duration_min from ${schema}.appointment_type`,
    )
    for (const row of rows) types[row.name_en] = { id: row.id, minutes: row.duration_min }
    const places = await migrator.query<{ id: string }>(`select id from ${schema}.location`)
    here = places.rows[0]?.id as string
    await asManager(async (client) => {
      elsewhere = await insert(client, 'location', { name: 'Second', is_default: false, active: true })
      clientId = await insert(client, 'client', {
        kind: 'person',
        first_name: 'Aysel',
        last_name: 'M',
        preferred_language: 'az',
      })
      const species = await client.query<{ id: string }>(`select id from ${schema}.species where code = 'dog'`)
      patientId = await insert(client, 'patient', { name: 'Reks', species_id: species.rows[0]?.id, sex: 'male' })
      vet = await insert(client, 'resource', { kind: 'provider', staff_member_id: practice.managerId })
      const rooms = await client.query<{ id: string }>(`select id from ${schema}.resource where kind = 'room'`)
      room = rooms.rows[0]?.id as string
    })
  }, 30_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
    await app?.end()
    await app2?.end()
  })

  const asManager = <T>(run: (client: pg.Client) => Promise<T>) => asPractice(app, practice, run)

  async function insert(client: pg.Client, table: string, row: Record<string, unknown>): Promise<string> {
    const columns = Object.keys(row)
    const { rows } = await client.query<{ id: string }>(
      `insert into ${schema}.${table} (${columns.join(', ')})
       values (${columns.map((_, index) => `$${index + 1}`).join(', ')}) returning id`,
      Object.values(row),
    )
    return rows[0]?.id as string
  }

  /** Each test's hours are its own, so that none meets another's claims. */
  let day = 0
  const freeDay = () => {
    day += 1
    return new Date(Date.UTC(2030, 0, day, 6)).getTime()
  }

  type Booking = { at: number; minutes?: number; type?: string; location?: string; claims?: string[]; row?: object }

  /** An appointment with its claims, those its type asks for unless told otherwise; its id. */
  async function book(client: pg.Client, booking: Booking) {
    const { at, type = 'Consultation', location = here, row } = booking
    const chosen = types[type]
    const ends = at + (booking.minutes ?? chosen?.minutes ?? 0) * 60_000
    const id = await insert(client, 'appointment', {
      location_id: location,
      client_id: clientId,
      patient_id: patientId,
      appointment_type_id: chosen?.id,
      starts_at: new Date(at),
      ends_at: new Date(ends),
      ...row,
    })
    for (const resourceId of booking.claims ?? [vet, room]) await claim(client, id, resourceId, at, ends)
    return id
  }

  const claim = (client: pg.Client, id: string, resourceId: string, from: number, to: number) =>
    insert(client, 'resource_booking', {
      resource_id: resourceId,
      period: `[${new Date(from).toISOString()},${new Date(to).toISOString()})`,
      claimant_kind: 'appointment',
      claimant_id: id,
    })

  const setStatus = (client: pg.Client, table: string, id: string, status: string) =>
    client.query(`update ${schema}.${table} set status = $2 where id = $1`, [id, status])
  const release = (client: pg.Client, id: string) =>
    client.query(`update ${schema}.resource_booking set status = 'cancelled' where claimant_id = $1`, [id])

  /** The error a request fails with, or undefined when it committed. */
  const failure = (request: Promise<unknown>) =>
    request.then(
      () => undefined,
      (error: unknown) => error,
    )
  /** The rule a request breaks and, for a deferred one, the row it lacks. */
  const broken = async (request: Promise<unknown>) => {
    const error = await failure(request)
    return [ruleOf(error), missingRowOf(error)]
  }

  describe('nothing is booked twice (RS-1)', () => {
    it('refuses a second claim of the vet or of the room that overlaps the first, and takes one that starts as it ends', async () => {
      const at = freeDay()
      await asManager((client) => book(client, { at }))
      const overlapping = at + 15 * 60_000
      const other = await asManager((client) =>
        insert(client, 'resource', { kind: 'room', location_id: here, name: 'B' }),
      )
      const vetTwice = await failure(asManager((client) => book(client, { at: overlapping, claims: [vet, other] })))
      expect(violatedKeyOf(vetTwice)).toBe('resource_booking_overlap')
      const roomTwice = await failure(asManager((client) => book(client, { at: overlapping, claims: [room] })))
      expect(violatedKeyOf(roomTwice)).toBe('resource_booking_overlap')
      await asManager((client) => book(client, { at: at + 30 * 60_000 }))
    })

    it('refuses the vet at another branch at the same hour: a vet has no location, every other resource has one', async () => {
      const at = freeDay()
      await asManager((client) => book(client, { at, type: 'House call', claims: [vet] }))
      const there = asManager((client) => book(client, { at, type: 'House call', location: elsewhere, claims: [vet] }))
      expect(violatedKeyOf(await failure(there))).toBe('resource_booking_overlap')
      for (const row of [
        { kind: 'provider', staff_member_id: practice.managerId, location_id: here },
        { kind: 'room', name: 'No place' },
        { kind: 'room', location_id: here, name: ' ' },
      ]) {
        const wrong = await failure(asManager((client) => insert(client, 'resource', row)))
        expect(wrong, JSON.stringify(row)).toMatchObject({ constraint: 'resource_provider_check' })
      }
    })

    it('lets one of two bookings at the same moment through', async () => {
      const at = freeDay()
      await beginAsPractice(app, practice)
      await beginAsPractice(app2, practice)
      await book(app, { at })
      const second = failure(book(app2, { at }))
      await app.query('commit')
      expect(violatedKeyOf(await second)).toBe('resource_booking_overlap')
      await app2.query('rollback')
    })
  })

  describe('an appointment is what its type says (RS-2)', () => {
    it('refuses another length, a missing or a doubled claim, and a claim of other time or of another branch’s room', async () => {
      const at = freeDay()
      expect(await broken(asManager((client) => book(client, { at, minutes: 45 })))).toEqual([
        'vetora.incomplete_booking',
        'appointment_type',
      ])
      const far = await asManager((client) =>
        insert(client, 'resource', { kind: 'room', location_id: elsewhere, name: 'Far' }),
      )
      const near = await asManager((client) =>
        insert(client, 'resource', { kind: 'room', location_id: here, name: 'Near' }),
      )
      for (const claims of [[], [vet], [room], [vet, room, near], [vet, far]]) {
        expect(await broken(asManager((client) => book(client, { at, claims })))).toEqual([
          'vetora.incomplete_booking',
          'resource_booking',
        ])
      }
      const shorter = asManager(async (client) => {
        const id = await book(client, { at, claims: [vet] })
        await claim(client, id, room, at, at + 60_000)
      })
      expect(await broken(shorter)).toEqual(['vetora.incomplete_booking', 'resource_booking'])
      expect(await broken(asManager((client) => book(client, { at, row: { patient_id: null } })))).toEqual([
        'vetora.incomplete_booking',
        'patient',
      ])
    })

    it('refuses a move without its claims, and a claim of nobody', async () => {
      const at = freeDay()
      const id = await asManager((client) => book(client, { at }))
      const moved = asManager((client) =>
        client.query(
          `update ${schema}.appointment set starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour' where id = $1`,
          [id],
        ),
      )
      expect(await broken(moved)).toEqual(['vetora.incomplete_booking', 'resource_booking'])
      const freed = asManager((client) => release(client, id))
      expect(await broken(freed)).toEqual(['vetora.incomplete_booking', 'resource_booking'])
      const nobody = asManager((client) => claim(client, practice.managerId, vet, at + 7_200_000, at + 7_300_000))
      expect(await broken(nobody)).toEqual(['vetora.incomplete_booking', 'appointment'])
    })

    it('holds a cancelled one to claiming nothing, which frees the hour', async () => {
      const at = freeDay()
      const id = await asManager((client) => book(client, { at }))
      expect(await broken(asManager((client) => setStatus(client, 'appointment', id, 'cancelled')))).toEqual([
        'vetora.incomplete_booking',
        'resource_booking',
      ])
      await asManager(async (client) => {
        await release(client, id)
        await setStatus(client, 'appointment', id, 'cancelled')
      })
      await asManager((client) => book(client, { at }))
    })

    it('leaves what is booked alone when its type changes, and a house call never takes a room', async () => {
      const at = freeDay()
      const id = await asManager((client) => book(client, { at, type: 'Procedure' }))
      const change = `update ${schema}.appointment_type set duration_min = $2, required_resource_kinds = $3 where id = $1`
      await asManager(async (client) => {
        await client.query(change, [types.Procedure?.id, 90, ['provider']])
        await setStatus(client, 'appointment', id, 'confirmed')
      })
      const houseCall = asManager((client) => client.query(change, [types['House call']?.id, 60, ['provider', 'room']]))
      expect(await failure(houseCall)).toMatchObject({ constraint: 'appointment_type_house_call_check' })
    })
  })

  describe('a status follows another only as listed (ADR 0015)', () => {
    /** A booked appointment, put through `path`; the last step's rule, if it breaks one. */
    const through = async (...path: string[]) => {
      const id = await asManager((client) => book(client, { at: freeDay() }))
      let last: unknown
      for (const status of path) {
        last = await failure(
          asManager(async (client) => {
            if (status === 'cancelled' || status === 'no_show') await release(client, id)
            await setStatus(client, 'appointment', id, status)
          }),
        )
      }
      return ruleOf(last)
    }

    it('takes an appointment from booked to completed, back from waiting, and to cancelled or missed', async () => {
      for (const path of [
        ['confirmed', 'waiting', 'in_progress', 'completed'],
        ['waiting', 'confirmed', 'no_show'],
        ['confirmed', 'in_progress', 'confirmed', 'cancelled'],
        ['waiting', 'in_progress', 'waiting'],
      ]) {
        expect(await through(...path), path.join(' ')).toBeUndefined()
      }
    })

    it('refuses what is over to begin again, and cancelling somebody who is here', async () => {
      for (const path of [
        ['cancelled', 'confirmed'],
        ['no_show', 'waiting'],
        ['completed'],
        ['confirmed', 'unconfirmed'],
        ['waiting', 'cancelled'],
        ['waiting', 'in_progress', 'cancelled'],
      ]) {
        expect(await through(...path), path.join(' ')).toBe('vetora.wrong_move')
      }
    })

    it('moves nobody’s appointment once they are here, or once it is over', async () => {
      for (const path of [['waiting'], ['cancelled']]) {
        const id = await asManager((client) => book(client, { at: freeDay() }))
        const moved = asManager(async (client) => {
          for (const status of path) {
            if (status === 'cancelled') await release(client, id)
            await setStatus(client, 'appointment', id, status)
          }
          await client.query(
            `update ${schema}.appointment set starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour' where id = $1`,
            [id],
          )
        })
        expect(ruleOf(await failure(moved)), path.join(' ')).toBe('vetora.wrong_move')
      }
    })

    it('keeps an arrival that left or was seen where it is, and a released claim released', async () => {
      const arrive = (row: object = {}) =>
        asManager((client) =>
          insert(client, 'arrival', {
            location_id: here,
            client_id: clientId,
            patient_id: patientId,
            kind: 'walk_in',
            priority: 1,
            ...row,
          }),
        )
      const id = await arrive()
      await asManager((client) => setStatus(client, 'arrival', id, 'left'))
      expect(ruleOf(await failure(asManager((client) => setStatus(client, 'arrival', id, 'waiting'))))).toBe(
        'vetora.wrong_move',
      )
      // Whoever is with the vet was called in by somebody.
      expect(await failure(arrive({ status: 'in_room' }))).toMatchObject({ constraint: 'arrival_called_check' })
      const booked = await asManager((client) => book(client, { at: freeDay() }))
      await asManager(async (client) => {
        await release(client, booked)
        await setStatus(client, 'appointment', booked, 'cancelled')
      })
      const again = asManager((client) =>
        client.query(`update ${schema}.resource_booking set status = 'active' where claimant_id = $1`, [booked]),
      )
      expect(ruleOf(await failure(again))).toBe('vetora.wrong_move')
    })
  })

  it('takes one arrival for an appointment, of its own patient, and a weight only while they are here', async () => {
    const appointmentId = await asManager((client) => book(client, { at: freeDay() }))
    const other = await asManager(async (client) => {
      const species = await client.query<{ id: string }>(`select id from ${schema}.species where code = 'cat'`)
      return insert(client, 'patient', { name: 'Məstan', species_id: species.rows[0]?.id, sex: 'female' })
    })
    const arrive = (patient: string) =>
      asManager((client) =>
        insert(client, 'arrival', {
          location_id: here,
          client_id: clientId,
          patient_id: patient,
          appointment_id: appointmentId,
          kind: 'booked',
          priority: 1,
        }),
      )
    expect(await failure(arrive(other))).toMatchObject({ constraint: 'arrival_appointment_patient_fkey' })
    const arrivalId = await arrive(patientId)
    expect(violatedKeyOf(await failure(arrive(patientId)))).toBe('arrival_appointment_once_idx')

    const weigh = (patient: string) =>
      asManager((client) =>
        insert(client, 'clinical_observation', {
          location_id: here,
          patient_id: patient,
          arrival_id: arrivalId,
          kind: 'weight',
          value: 12.5,
          unit: 'kg',
          measured_by: practice.managerId,
        }),
      )
    expect(await failure(weigh(other))).toMatchObject({ constraint: 'clinical_observation_arrival_patient_fkey' })
    await weigh(patientId)
    await asManager((client) => setStatus(client, 'arrival', arrivalId, 'left'))
    expect(ruleOf(await failure(weigh(patientId)))).toBe('vetora.frozen_record')
    // Gone, so they may come back.
    await arrive(patientId)
  })

  it('tells whoever listens which topic changed in which practice, and nothing else, as the change commits', async () => {
    const heard: (string | undefined)[] = []
    const listener = new pg.Client({ connectionString: urls.app, application_name: 'scheduling.test listen' })
    await listener.connect()
    listener.on('notification', ({ payload }) => heard.push(payload))
    await listener.query('listen vetora_changes')
    try {
      await asManager((client) => book(client, { at: freeDay() }))
      await failure(asManager((client) => book(client, { at: freeDay(), claims: [] })))
      await expect.poll(() => heard).toEqual([`${practice.schema} schedule`])
    } finally {
      await listener.end()
    }
  })
})
