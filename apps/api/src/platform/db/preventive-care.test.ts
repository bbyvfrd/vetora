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
 * What is given on a schedule (#91; spec #90; ADR 0017), seam 1: what the database itself guarantees, through the
 * practice role as a request writes, whatever the API does. The API seam is src/http/preventive.test.ts.
 */
describe.skipIf(!databaseTestsEnabled())('preventive care (#91, seam 1)', () => {
  let urls: TestDatabaseUrls
  /** vetora_app on vetora_test: what a request sees. */
  let app: pg.Client
  let practice: TestPractice
  let schema: string
  let vet: string
  let locationId: string
  let productId: string
  const protocols = { rabies: '', deworming: '' }

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    app = new pg.Client({ connectionString: urls.app, application_name: 'preventive-care.test' })
    await app.connect()
    practice = await provisionTestPractice(urls)
    schema = pg.escapeIdentifier(practice.schema)
    vet = await insertedId('staff_member', {
      id: practice.practiceId,
      display_name: 'Dr. Leyla',
      roles: ['veterinarian'],
      synced_at: new Date(),
    })
    productId = await insertedId('product', {
      kind: 'drug',
      name_en: 'Nobivac Rabies',
      stock_unit: 'ampoule',
      is_controlled: false,
      requires_prescription: false,
      current_price_minor: 1000,
    })
    locationId = (await run(`select id from ${schema}.location where is_default`)).rows[0]?.id
    const seeded = await run(
      `select p.id, p.name_en from ${schema}.preventive_protocol p join ${schema}.species s on s.id = p.species_id
       where s.code = 'dog'`,
    )
    const named = (name: string) => seeded.rows.find((row) => row.name_en === name)?.id
    protocols.rabies = named('Rabies')
    protocols.deworming = named('Deworming')
  }, 30_000)

  afterAll(async () => {
    await practice?.drop()
    await app?.end()
  })

  /** One request, as the vet once there is one. */
  const run = (sql: string, values: unknown[] = []) =>
    asPractice(app, practice, (client) => client.query(sql, values), vet ? { actor: vet } : {})
  const insert = (table: string, row: Record<string, unknown>) => {
    const names = Object.keys(row)
    const places = names.map((_, index) => `$${index + 1}`)
    return run(
      `insert into ${schema}.${table} (${names.join(', ')}) values (${places.join(', ')}) returning id`,
      Object.values(row),
    )
  }
  const insertedId = async (table: string, row: Record<string, unknown>): Promise<string> =>
    (await insert(table, row)).rows[0]?.id
  /** What a statement was refused with, a rule or a constraint; undefined when it was not. */
  const refusal = (work: Promise<unknown>) =>
    work.then(
      () => undefined,
      (error: { constraint?: string }) => ruleOf(error) ?? error.constraint ?? String(error),
    )

  /** A patient at a visit, where the product was refused: given, it would need its lot and its charge too. */
  async function visited() {
    const clientId = await insertedId('client', {
      first_name: 'Aysel',
      last_name: 'Məmmədova',
      preferred_language: 'az',
    })
    const dog = (await run(`select id from ${schema}.species where code = 'dog'`)).rows[0]?.id
    const patientId = await insertedId('patient', { name: 'Reks', species_id: dog, sex: 'male' })
    const visitId = await insertedId('encounter', {
      location_id: locationId,
      patient_id: patientId,
      client_id: clientId,
      veterinarian_id: vet,
      reported_by_client_id: clientId,
    })
    const administrationId = await insertedId('administration', {
      location_id: locationId,
      encounter_id: visitId,
      product_id: productId,
      status: 'refused',
      performed_by: vet,
    })
    return { patientId, visitId, administrationId }
  }

  const record = (of: Awaited<ReturnType<typeof visited>>, over: Record<string, unknown> = {}) => ({
    patient_id: of.patientId,
    protocol_id: protocols.rabies,
    encounter_id: of.visitId,
    administration_id: of.administrationId,
    product_id: productId,
    given_on: '2026-12-01',
    next_due_on: '2027-12-01',
    recorded_by: vet,
    ...over,
  })
  const recorded = (...args: Parameters<typeof record>) => refusal(insert('preventive_record', record(...args)))
  const due = (patientId: string, recordId: string, protocolId = protocols.rabies) =>
    refusal(
      insert('due_item', {
        patient_id: patientId,
        protocol_id: protocolId,
        record_id: recordId,
        due_on: '2027-12-01',
      }),
    )

  it('a record names what was given at a visit of the same patient, or nothing of the clinic at all', async () => {
    const [reks, bonka] = [await visited(), await visited()]
    expect(await recorded(reks, { patient_id: bonka.patientId })).toBe('preventive_record_encounter_patient_fkey')
    expect(await recorded(reks, { administration_id: bonka.administrationId })).toBe(
      'preventive_record_administration_fkey',
    )
    for (const missing of ['encounter_id', 'administration_id', 'product_id']) {
      expect(await recorded(reks, { [missing]: null }), missing).toBe('preventive_record_given_check')
    }
    expect(await recorded(reks, { product_name: 'Rabisin' })).toBe('preventive_record_given_check')
    expect(await recorded(reks)).toBeUndefined()
    expect(await recorded(reks)).toBe('preventive_record_administration_idx')
    const elsewhere = { encounter_id: null, administration_id: null, product_id: null, product_name: 'Rabisin' }
    expect(await recorded(reks, elsewhere)).toBeUndefined()
  })

  it('CR-1: a record is taken off once and otherwise never changed; the next one is due after it', async () => {
    const reks = await visited()
    expect(await recorded(reks, { next_due_on: '2026-12-01' })).toBe('preventive_record_next_check')
    const id = await insertedId('preventive_record', record(reks))
    const change = (set: string) => refusal(run(`update ${schema}.preventive_record set ${set} where id = $1`, [id]))
    expect(await change("given_on = '2026-11-01'")).toContain('permission denied')
    expect(await change('removed_at = now()')).toBe('preventive_record_removed_check')
    expect(await change(`removed_at = now(), removed_by = '${vet}'`)).toBeUndefined()
    expect(await change(`removed_at = now(), removed_by = '${vet}'`)).toBe('vetora.set_once')
    // What was given can be recorded again, rightly this time.
    expect(await recorded(reks, { protocol_id: protocols.deworming })).toBeUndefined()
  })

  it('PT-3: a patient has one open due item for a protocol, of a record of theirs under it', async () => {
    const [reks, bonka] = [await visited(), await visited()]
    const id = await insertedId('preventive_record', record(reks))
    expect(await due(bonka.patientId, id)).toBe('due_item_record_patient_protocol_fkey')
    expect(await due(reks.patientId, id, protocols.deworming)).toBe('due_item_record_patient_protocol_fkey')
    expect(await due(reks.patientId, id)).toBeUndefined()
    expect(await due(reks.patientId, id)).toBe('due_item_open_protocol_idx')
    await run(`update ${schema}.due_item set status = 'done' where patient_id = $1`, [reks.patientId])
    expect(await due(reks.patientId, id)).toBeUndefined()
  })

  it('a recheck is a visit’s own, one at a time; booked names the appointment', async () => {
    const [reks, bonka] = [await visited(), await visited()]
    const recheck = (visitId: string) =>
      refusal(insert('due_item', { patient_id: reks.patientId, source_encounter_id: visitId, due_on: '2027-01-10' }))
    expect(await recheck(bonka.visitId)).toBe('due_item_source_encounter_patient_fkey')
    expect(await recheck(reks.visitId)).toBeUndefined()
    expect(await recheck(reks.visitId)).toBe('due_item_open_recheck_idx')
    const booked = run(`update ${schema}.due_item set status = 'booked' where patient_id = $1`, [reks.patientId])
    expect(await refusal(booked)).toBe('due_item_booked_check')
    // What for is the visit's to say, of its recheck alone.
    const id = await insertedId('preventive_record', record(bonka))
    expect(await due(bonka.patientId, id)).toBeUndefined()
    const given = run(`update ${schema}.due_item set reason = 'Tikişlər' where patient_id = $1`, [bonka.patientId])
    expect(await refusal(given)).toBe('due_item_reason_check')
  })
})
