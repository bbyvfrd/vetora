import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ruleOf } from './errors.js'
import { migrate } from './migrator.js'
import {
  asPractice,
  beginAsPractice,
  databaseTestsEnabled,
  PERMISSION_DENIED,
  provisionTestPractice,
  refusalOf,
  resetTestDatabase,
  type TestDatabaseUrls,
  type TestPractice,
  testDatabaseUrls,
} from './test-support.js'

/**
 * A prescription and its lines (#43; spec #41, "What the database refuses, whatever the code does"; AC-14, RX-2), seam
 * 1: what the database itself guarantees, through the practice role as a request writes, whatever the API does: who
 * issues it and under which care relationship, the freeze after, the one cancel, a removed line, and the visit that
 * cannot be discarded under it. The API seam is src/http/prescriptions.test.ts.
 */

const CHECK_VIOLATION = '23514'
const FOREIGN_KEY_VIOLATION = '23503'
const UNIQUE_VIOLATION = '23505'

describe.skipIf(!databaseTestsEnabled())('the prescription and its lines (#43, seam 1)', () => {
  let urls: TestDatabaseUrls
  /** Two connections as vetora_app: what two requests at once see. */
  let app: pg.Client
  let other: pg.Client
  let migrator: pg.Client
  let practice: TestPractice
  let schema: string
  const staff = { vet: '', otherVet: '', formerVet: '', assistant: '' }
  let locationId: string
  let productId: string

  const connected = async (url: string, name: string) => {
    const client = new pg.Client({ connectionString: url, application_name: name })
    await client.connect()
    return client
  }

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connected(urls.migrator, 'prescriptions.test')
    app = await connected(urls.app, 'prescriptions.test app')
    other = await connected(urls.app, 'prescriptions.test other')
    practice = await provisionTestPractice(urls)
    schema = pg.escapeIdentifier(practice.schema)
    await asPractice(app, practice, async (client) => {
      for (const [key, roles] of [
        ['vet', '{veterinarian}'],
        ['otherVet', '{veterinarian}'],
        ['formerVet', '{veterinarian}'],
        ['assistant', '{assistant}'],
      ] as const) {
        staff[key] = await insertedId(
          client,
          `insert into ${schema}.staff_member (id, display_name, roles, synced_at) values (uuidv7(), $1, $2, now())`,
          [key, roles],
        )
      }
      await client.query(`update ${schema}.staff_member set active = false where id = $1`, [staff.formerVet])
      const here = await client.query<{ id: string }>(`select id from ${schema}.location where is_default`)
      locationId = here.rows[0]?.id as string
      productId = await insertedId(
        client,
        `insert into ${schema}.product
           (kind, name_en, stock_unit, is_controlled, requires_prescription, current_price_minor)
         values ('drug', 'Amoxicillin', 'tablet', false, true, 50)`,
      )
    })
  }, 30_000)

  afterAll(async () => {
    await practice?.drop()
    await Promise.all([migrator?.end(), app?.end(), other?.end()])
  })

  async function insertedId(client: pg.Client, insert: string, values: unknown[] = []): Promise<string> {
    const row = await client.query<{ id: string }>(`${insert} returning id`, values)
    return row.rows[0]?.id as string
  }

  /** One request as `actor` (the vet unless given). */
  const as = <T>(run: (client: pg.Client) => Promise<T>, actor = staff.vet) => asPractice(app, practice, run, { actor })
  const run = (sql: string, values: unknown[], actor?: string) => as((client) => client.query(sql, values), actor)

  /** A draft visit of a new patient. */
  async function visited() {
    return as(async (client) => {
      const clientId = await insertedId(
        client,
        `insert into ${schema}.client (first_name, last_name, preferred_language) values ('Aysel', 'Məmmədova', 'az')`,
      )
      const patientId = await insertedId(
        client,
        `insert into ${schema}.patient (name, species_id, sex)
         select 'Şəkər', id, 'female' from ${schema}.species where code = 'dog'`,
      )
      const visitId = await insertedId(
        client,
        `insert into ${schema}.encounter (location_id, patient_id, client_id, veterinarian_id) values ($1, $2, $3, $4)`,
        [locationId, patientId, clientId, staff.vet],
      )
      return { visitId, patientId }
    })
  }

  const relationship = (patientId: string, vet = staff.vet, lapses = "now() + interval '12 months'") =>
    as((client) =>
      insertedId(
        client,
        `insert into ${schema}.care_relationship (patient_id, veterinarian_id, established_at, lapses_at)
         values ($1, $2, now() - interval '1 month', ${lapses})`,
        [patientId, vet],
      ),
    )

  const insertLine = (prescriptionId: string, client: pg.Client) =>
    insertedId(
      client,
      `insert into ${schema}.prescription_line
         (prescription_id, product_id, dose_amount, dose_unit, route, frequency, duration_days, quantity,
          dispense_at_clinic, sort)
       values ($1, $2, 1, 'tablet', 'oral', 'twice_a_day', 7, 14, true, 1)`,
      [prescriptionId, productId],
    )

  /** A draft prescription of a new visit with one line. */
  async function drafted(actor = staff.vet) {
    const visit = await visited()
    return as(async (client) => {
      const id = await insertedId(
        client,
        `insert into ${schema}.prescription (encounter_id, patient_id, prescriber_id) values ($1, $2, $3)`,
        [visit.visitId, visit.patientId, actor],
      )
      return { ...visit, id, lineId: await insertLine(id, client) }
    }, actor)
  }

  const ISSUE = () =>
    `update ${schema}.prescription
     set status = 'issued', issued_at = now(), prescriber_id = $2, care_relationship_id = $3 where id = $1`
  const issue = (id: string, relationshipId: string | null, actor = staff.vet, prescriber = actor) =>
    run(ISSUE(), [id, prescriber, relationshipId], actor)

  /** An issued prescription with one line. */
  async function issued() {
    const draft = await drafted()
    await issue(draft.id, await relationship(draft.patientId))
    return draft
  }

  const cancel = (id: string, reason: string | null = 'Wrong medicine') =>
    run(
      `update ${schema}.prescription set status = 'cancelled', cancelled_at = now(), cancel_reason = $2 where id = $1`,
      [id, reason],
    )
  const discard = (visitId: string) =>
    run(`update ${schema}.encounter set status = 'discarded' where id = $1`, [visitId])

  const statusOf = async (table: 'prescription' | 'encounter', id: string) =>
    (await migrator.query<{ status: string }>(`select status from ${schema}.${table} where id = $1`, [id])).rows[0]
      ?.status

  it('IN-1: a prescription and its line each write one audit_event row naming the actor, and refuse a write without one', async () => {
    const { id, lineId, visitId, patientId } = await drafted()
    for (const [table, row] of [
      ['prescription', id],
      ['prescription_line', lineId],
    ] as const) {
      const audited = await migrator.query(
        `select action, actor_id, source from ${schema}.audit_event where table_name = $1 and row_id = $2`,
        [table, row],
      )
      expect(audited.rows, table).toEqual([{ action: 'insert', actor_id: staff.vet, source: 'request' }])
    }
    const unnamed = asPractice(
      app,
      practice,
      (client) =>
        client.query(
          `insert into ${schema}.prescription (encounter_id, patient_id, prescriber_id) values ($1, $2, $3)`,
          [visitId, patientId, staff.vet],
        ),
      { actor: null },
    )
    expect(ruleOf(await refusalOf(unnamed))).toBe('vetora.no_actor')
  })

  it('a veterinarian with the current care relationship issues a prescription that has a line', async () => {
    const { id } = await issued()
    expect(await statusOf('prescription', id)).toBe('issued')
  })

  it('RX-2: issuing as anyone but the acting, active veterinarian is refused, whoever is named', async () => {
    const { id, patientId } = await drafted()
    const relationshipId = await relationship(patientId)
    for (const [actor, prescriber] of [
      [staff.assistant, staff.assistant],
      [staff.assistant, staff.vet],
      [staff.vet, staff.otherVet],
      [staff.formerVet, staff.formerVet],
    ] as const) {
      expect(ruleOf(await refusalOf(issue(id, relationshipId, actor, prescriber)))).toBe('vetora.not_veterinarian')
    }
    expect(await statusOf('prescription', id)).toBe('draft')
  })

  it('AC-14: issuing without a current care relationship is refused: none, another patient’s, lapsed, or a colleague’s once delegation is off', async () => {
    const { id, patientId } = await drafted()
    const elsewhere = await relationship((await visited()).patientId)
    const lapsed = await relationship(patientId, staff.vet, "now() - interval '1 day'")
    const colleagues = await relationship(patientId, staff.otherVet)
    const setDelegation = (on: boolean) => run(`update ${schema}.practice_settings set delegation_enabled = $1`, [on])
    await setDelegation(false)
    try {
      for (const [label, relationshipId] of [
        ['none', null],
        ['another patient’s', elsewhere],
        ['lapsed', lapsed],
        ['a colleague’s', colleagues],
      ] as const) {
        expect(ruleOf(await refusalOf(issue(id, relationshipId))), label).toBe('vetora.no_care_relationship')
      }
    } finally {
      await setDelegation(true)
    }
    await issue(id, colleagues)
    expect(await statusOf('prescription', id)).toBe('issued')
  })

  it('a prescription with no live line is refused: its only line removed, or inserted issued', async () => {
    const { id, lineId, patientId } = await drafted()
    const relationshipId = await relationship(patientId)
    await run(`update ${schema}.prescription_line set removed_at = now() where id = $1`, [lineId])
    expect(ruleOf(await refusalOf(issue(id, relationshipId)))).toBe('vetora.prescription_line_required')

    const visit = await visited()
    const direct = run(
      `insert into ${schema}.prescription
         (encounter_id, patient_id, prescriber_id, status, issued_at, care_relationship_id)
       values ($1, $2, $3, 'issued', now(), $4)`,
      [visit.visitId, visit.patientId, staff.vet, await relationship(visit.patientId)],
    )
    expect(ruleOf(await refusalOf(direct))).toBe('vetora.prescription_line_required')
  })

  it('a prescription cancelled as if it had been issued meets the issue’s rules: from a draft, or inserted so', async () => {
    const { id, patientId } = await drafted()
    const lapsed = await relationship(patientId, staff.vet, "now() - interval '1 day'")
    const pretended = run(
      `update ${schema}.prescription
       set status = 'cancelled', issued_at = now(), care_relationship_id = $2, cancelled_at = now(), cancel_reason = 'x'
       where id = $1`,
      [id, lapsed],
    )
    expect(ruleOf(await refusalOf(pretended))).toBe('vetora.no_care_relationship')

    const visit = await visited()
    const inserted = run(
      `insert into ${schema}.prescription
         (encounter_id, patient_id, prescriber_id, status, issued_at, care_relationship_id, cancelled_at, cancel_reason)
       values ($1, $2, $3, 'cancelled', now(), $4, now(), 'x')`,
      [visit.visitId, visit.patientId, staff.vet, await relationship(visit.patientId)],
    )
    expect(ruleOf(await refusalOf(inserted))).toBe('vetora.prescription_line_required')
  })

  it('once issued, a change to the prescription or its line, a new line, and a way back to draft are refused as frozen', async () => {
    const { id, lineId } = await issued()
    for (const [label, work] of [
      ['notes', () => run(`update ${schema}.prescription set notes = 'x' where id = $1`, [id])],
      ['a second issue', () => issue(id, null)],
      ['the line', () => run(`update ${schema}.prescription_line set quantity = 20 where id = $1`, [lineId])],
      ['its removal', () => run(`update ${schema}.prescription_line set removed_at = now() where id = $1`, [lineId])],
      ['a new line', () => as((client) => insertLine(id, client))],
      ['back to draft', () => run(`update ${schema}.prescription set status = 'draft' where id = $1`, [id])],
    ] as const) {
      expect(ruleOf(await refusalOf(work())), label).toBe('vetora.frozen_record')
    }
  })

  it('cancelling with a reason succeeds once, and a cancelled prescription never changes again', async () => {
    const { id, lineId } = await issued()
    expect(await refusalOf(cancel(id, '  '))).toMatchObject({ code: CHECK_VIOLATION })
    await cancel(id)
    expect(await statusOf('prescription', id)).toBe('cancelled')

    for (const [label, work] of [
      ['a second cancel', () => cancel(id, 'Another reason')],
      ['issued again', () => run(`update ${schema}.prescription set status = 'issued' where id = $1`, [id])],
      ['its line', () => run(`update ${schema}.prescription_line set quantity = 1 where id = $1`, [lineId])],
    ] as const) {
      expect(ruleOf(await refusalOf(work())), label).toBe('vetora.frozen_record')
    }
  })

  it('a removed line stays in the table and cannot be restored; a line keeps its medication, and nothing is deleted', async () => {
    const { lineId } = await drafted()
    await run(`update ${schema}.prescription_line set quantity = 20, instructions = 'with food' where id = $1`, [
      lineId,
    ])
    expect(
      await refusalOf(run(`update ${schema}.prescription_line set product_id = uuidv7() where id = $1`, [lineId])),
    ).toMatchObject(PERMISSION_DENIED)
    await run(`update ${schema}.prescription_line set removed_at = now() where id = $1`, [lineId])
    const restore = run(`update ${schema}.prescription_line set removed_at = null where id = $1`, [lineId])
    expect(ruleOf(await refusalOf(restore))).toBe('vetora.set_once')
    expect(await refusalOf(run(`delete from ${schema}.prescription_line where id = $1`, [lineId]))).toMatchObject(
      PERMISSION_DENIED,
    )
    const kept = await migrator.query(
      `select removed_at is not null as removed from ${schema}.prescription_line where id = $1`,
      [lineId],
    )
    expect(kept.rows).toEqual([{ removed: true }])
  })

  it('is for the visit’s own patient, and a visit has one draft at a time', async () => {
    const { visitId, patientId } = await drafted()
    const insert = (visit: string, patient: string) =>
      refusalOf(
        run(`insert into ${schema}.prescription (encounter_id, patient_id, prescriber_id) values ($1, $2, $3)`, [
          visit,
          patient,
          staff.vet,
        ]),
      )
    const elsewhere = await visited()
    expect(await insert(elsewhere.visitId, patientId)).toMatchObject({ code: FOREIGN_KEY_VIOLATION })
    expect(await insert(visitId, patientId)).toMatchObject({ code: UNIQUE_VIOLATION })
  })

  it('RX-2: a visit with an issued prescription cannot be discarded; one cancelled after issue does not block it, and a discarded visit takes no new one', async () => {
    const { id, visitId, patientId } = await issued()
    expect(ruleOf(await refusalOf(discard(visitId)))).toBe('vetora.visit_has_medicines')
    expect(await statusOf('encounter', visitId)).toBe('draft')

    await cancel(id)
    await discard(visitId)
    expect(await statusOf('encounter', visitId)).toBe('discarded')
    const late = run(
      `insert into ${schema}.prescription (encounter_id, patient_id, prescriber_id) values ($1, $2, $3)`,
      [visitId, patientId, staff.vet],
    )
    expect(ruleOf(await refusalOf(late))).toBe('vetora.frozen_record')
  })

  it('a draft left on a discarded visit cannot be issued', async () => {
    const { id, visitId, patientId } = await drafted()
    const relationshipId = await relationship(patientId)
    await discard(visitId)
    expect(ruleOf(await refusalOf(issue(id, relationshipId)))).toBe('vetora.frozen_record')
    expect(await statusOf('prescription', id)).toBe('draft')
  })

  /** A reading of the visit's patient. */
  const observed = (visit: { visitId: string; patientId: string }, value: number, kind = 'weight', unit = 'kg') =>
    as((client) =>
      insertedId(
        client,
        `insert into ${schema}.clinical_observation (location_id, patient_id, encounter_id, kind, value, unit, measured_by)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [locationId, visit.patientId, visit.visitId, kind, value, unit, staff.vet],
      ),
    )
  const calculate = (lineId: string, observationId: string, weightKg: number) =>
    as((client) =>
      insertedId(
        client,
        `insert into ${schema}.dose_calculation
           (prescription_line_id, weight_observation_id, weight_kg, species_id, concentration, concentration_unit,
            dose_per_kg, dose_unit, result_amount, result_unit, calculated_by)
         select $1, $2, $3, id, 0.5, 'mg', 0.05, 'mg', 0.42, 'tablet', $4 from ${schema}.species where code = 'dog'`,
        [lineId, observationId, weightKg, staff.vet],
      ),
    )

  it('AC-6, PT-2: a corrected weight leaves the saved calculation with its weight and value; neither is changed or deleted', async () => {
    const draft = await drafted()
    const weight = await observed(draft, 4.2)
    const id = await calculate(draft.lineId, weight, 4.2)
    await observed(draft, 3.9)
    const kept = await migrator.query(
      `select weight_observation_id, weight_kg::float8 as kg from ${schema}.dose_calculation where prescription_line_id = $1`,
      [draft.lineId],
    )
    expect(kept.rows).toEqual([{ weight_observation_id: weight, kg: 4.2 }])

    for (const [label, sql, row] of [
      ['change', `update ${schema}.dose_calculation set weight_kg = 3.9 where id = $1`, id],
      ['delete', `delete from ${schema}.dose_calculation where id = $1`, id],
      ['the weight', `update ${schema}.clinical_observation set value = 3.9 where id = $1`, weight],
    ] as const) {
      expect(await refusalOf(run(sql, [row])), label).toMatchObject(PERMISSION_DENIED)
    }
    const audited = await migrator.query(`select action, actor_id from ${schema}.audit_event where row_id = $1`, [id])
    expect(audited.rows).toEqual([{ action: 'insert', actor_id: staff.vet }])
  })

  it('RX-5: a calculation on another patient’s weight, on a reading that is no weight or not there, or with another value is refused, and one of no line', async () => {
    const draft = await drafted()
    for (const [label, observation, kg] of [
      ['another patient’s', await observed(await visited(), 4.2), 4.2],
      ['a temperature', await observed(draft, 38.5, 'temperature', '°C'), 38.5],
      ['another value', await observed(draft, 4.2), 4.3],
      ['no reading', randomUUID(), 4.2],
    ] as const) {
      expect(ruleOf(await refusalOf(calculate(draft.lineId, observation, kg))), label).toBe('vetora.wrong_dose_weight')
    }
    const weight = await observed(draft, 4.2)
    expect(ruleOf(await refusalOf(calculate(randomUUID(), weight, 4.2)))).toBe('vetora.frozen_record')
  })

  it('once the prescription is issued, a new calculation of its line is refused as frozen', async () => {
    const prescription = await issued()
    const weight = await observed(prescription, 4.2)
    expect(ruleOf(await refusalOf(calculate(prescription.lineId, weight, 4.2)))).toBe('vetora.frozen_record')
  })

  /**
   * `work` on one connection beside an issue under way on another, committed once `work` waits for its lock; what
   * `work` was refused with.
   */
  async function besideAnIssue(id: string, patientId: string, work: () => Promise<unknown>) {
    const relationshipId = await relationship(patientId)
    const pid = (await app.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid
    await beginAsPractice(other, practice, { actor: staff.vet })
    await other.query(ISSUE(), [id, staff.vet, relationshipId])
    const refused = refusalOf(work())
    try {
      await expect
        .poll(
          async () => (await migrator.query('select 1 from pg_locks where pid = $1 and not granted', [pid])).rowCount,
        )
        .toBe(1)
    } finally {
      await other.query('commit')
    }
    return refused
  }

  it('a discard beside an issue under way waits for it and is refused', async () => {
    const { id, visitId, patientId } = await drafted()
    expect(ruleOf(await besideAnIssue(id, patientId, () => discard(visitId)))).toBe('vetora.visit_has_medicines')
  })

  it('a line added beside an issue under way waits for it and is refused', async () => {
    const { id, patientId } = await drafted()
    const refused = await besideAnIssue(id, patientId, () => as((client) => insertLine(id, client)))
    expect(ruleOf(refused)).toBe('vetora.frozen_record')
  })
})
