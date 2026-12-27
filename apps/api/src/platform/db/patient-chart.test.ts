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
 * The patient's chart (#84, #85, #87; spec #83; CR-6, PT-1, PT-4, ADR 0016), seam 1: what the database itself guarantees,
 * through the practice role as a request writes, whatever the code does.
 */
describe.skipIf(!databaseTestsEnabled())('the patient chart (#84, #85, seam 1)', () => {
  let urls: TestDatabaseUrls
  /** vetora_app on vetora_test: what a request sees. */
  let app: pg.Client
  let practice: TestPractice
  let schema: string
  let clientId: string
  let patientId: string
  /** A visit of the patient's, and one of another's. */
  let visitId: string
  let otherVisitId: string

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    app = new pg.Client({ connectionString: urls.app, application_name: 'patient-chart.test app' })
    await app.connect()
    practice = await provisionTestPractice(urls)
    schema = pg.escapeIdentifier(practice.schema)
    clientId = await insert('client', { first_name: 'Aysel', last_name: 'M', preferred_language: 'az' })
    patientId = await animal('Reks')
    visitId = await visitOf(patientId)
    otherVisitId = await visitOf(await animal('Məstan'))
  }, 30_000)

  afterAll(async () => {
    await practice?.drop()
    await app?.end()
  })

  const run = (text: string, values: unknown[] = []) =>
    asPractice(app, practice, (client) => client.query<Record<string, unknown>>(text, values))

  async function insert(table: string, row: Record<string, unknown>): Promise<string> {
    const columns = Object.keys(row)
    const { rows } = await run(
      `insert into ${schema}.${table} (${columns.join(', ')})
       values (${columns.map((_, index) => `$${index + 1}`).join(', ')}) returning id`,
      Object.values(row),
    )
    return rows[0]?.id as string
  }

  async function animal(name: string): Promise<string> {
    const { rows } = await run(`select id from ${schema}.species where code = 'dog'`)
    return insert('patient', { name, species_id: rows[0]?.id, sex: 'male' })
  }

  async function visitOf(patient: string): Promise<string> {
    const { rows } = await run(`select id from ${schema}.location`)
    return insert('encounter', {
      location_id: rows[0]?.id,
      patient_id: patient,
      client_id: clientId,
      veterinarian_id: practice.managerId,
    })
  }

  /** What a request was refused with: a rule's name, or the constraint it broke; undefined when it went through. */
  const refused = (request: Promise<unknown>) =>
    request.then(
      () => undefined,
      (error: { constraint?: string }) => ruleOf(error) ?? error.constraint ?? String(error),
    )

  it('CR-6: a problem outlives its visit, and names only visits of its own patient', async () => {
    const problem = await insert('patient_problem', {
      patient_id: patientId,
      title: 'Otitis',
      opened_in_encounter_id: visitId,
    })
    await run(`update ${schema}.encounter set status = 'discarded' where id = $1`, [visitId])
    const { rows } = await run(`select status, title from ${schema}.patient_problem where id = $1`, [problem])
    expect(rows).toEqual([{ status: 'active', title: 'Otitis' }])
    expect(
      await refused(
        insert('patient_problem', { patient_id: patientId, title: 'Otitis', opened_in_encounter_id: otherVisitId }),
      ),
    ).toBe('patient_problem_opened_in_patient_fkey')
    expect(
      await refused(
        run(
          `update ${schema}.patient_problem
           set status = 'resolved', resolved_at = now(), resolved_in_encounter_id = $2 where id = $1`,
          [problem, otherVisitId],
        ),
      ),
    ).toBe('patient_problem_resolved_in_patient_fkey')
  })

  it('CR-6: a problem is resolved with when, an open one without, and has words', async () => {
    const problem = await insert('patient_problem', { patient_id: patientId, title: 'Gingivitis' })
    const set = (change: string) =>
      refused(run(`update ${schema}.patient_problem set ${change} where id = $1`, [problem]))
    expect(await set("status = 'resolved'")).toBe('patient_problem_resolved_check')
    expect(await set('resolved_at = now()')).toBe('patient_problem_resolved_check')
    expect(await set("status = 'resolved', resolved_at = now()")).toBeUndefined()
    expect(await set("title = ' '")).toBe('patient_problem_title_check')
  })

  it('IN-1: an alert is cleared once, by somebody, and nothing else of it changes', async () => {
    const alert = await insert('patient_alert', { patient_id: patientId, kind: 'behaviour', text: 'Dişləyir' })
    const set = (change: string) => refused(run(`update ${schema}.patient_alert set ${change} where id = $1`, [alert]))
    expect(await set("text = 'Sakitdir'")).toMatch(/permission denied/)
    expect(await set('cleared_at = now()')).toBe('patient_alert_cleared_check')
    const cleared = `cleared_at = now(), cleared_by = '${practice.managerId}'`
    expect(await set(cleared)).toBeUndefined()
    expect(await set('cleared_at = null, cleared_by = null')).toBe('vetora.set_once')
    expect(await refused(run(`delete from ${schema}.patient_alert where id = $1`, [alert]))).toMatch(
      /permission denied/,
    )
  })

  it('PT-4: a death has its day, and only a death does', async () => {
    const id = await animal('Bobik')
    const set = (change: string) => refused(run(`update ${schema}.patient set ${change} where id = $1`, [id]))
    expect(await set("life_status = 'deceased'")).toBe('patient_deceased_check')
    expect(await set('deceased_on = current_date')).toBe('patient_deceased_check')
    expect(await set("life_status = 'deceased', deceased_on = current_date")).toBeUndefined()
  })

  it('PT-1: an owner written today is replaced today, and there is still one at a time', async () => {
    const id = await animal('Ağca')
    const own = (from: string) =>
      insert('ownership', { patient_id: id, client_id: clientId, role: 'owner', valid_from: from })
    const today = new Date().toISOString().slice(0, 10)
    const first = await own(today)
    expect(await refused(own(today))).toBe('ownership_one_owner')
    await run(`update ${schema}.ownership set valid_to = valid_from where id = $1`, [first])
    expect(await refused(own(today))).toBeUndefined()
    expect(await refused(own(today))).toBe('ownership_one_owner')
  })

  it('a file names its patient and a visit only of theirs, and is taken off once, by somebody (#87, ADR 0016)', async () => {
    const attach = (more: Record<string, unknown> = {}) =>
      insert('file', {
        storage_key: `${practice.schema}/${crypto.randomUUID()}`,
        content_type: 'application/pdf',
        size_bytes: 10,
        sha256: 'a'.repeat(64),
        original_name: 'analiz.pdf',
        kind: 'lab_pdf',
        patient_id: patientId,
        uploaded_by: practice.managerId,
        ...more,
      })
    expect(await refused(attach({ encounter_id: otherVisitId }))).toBe('file_encounter_patient_fkey')
    expect(await refused(attach({ content_type: 'text/html' }))).toBe('file_content_type_check')
    const file = await attach({ encounter_id: visitId })

    const set = (change: string) => refused(run(`update ${schema}.file set ${change} where id = $1`, [file]))
    expect(await set("original_name = 'b.pdf'")).toMatch(/permission denied/)
    expect(await set('removed_at = now()')).toBe('file_removed_check')
    const removed = `removed_at = now(), removed_by = '${practice.managerId}'`
    expect(await set(removed)).toBeUndefined()
    expect(await set(removed)).toBe('vetora.set_once')
    expect(await refused(run(`delete from ${schema}.file where id = $1`, [file]))).toMatch(/permission denied/)
  })

  it('an issued document is of what its kind says, of a visit only of its patient, once, and never changes (#96, ADR 0018)', async () => {
    const issue = (more: Record<string, unknown> = {}) =>
      insert('issued_document', {
        kind: 'consent_form',
        language: 'az',
        template_version: 1,
        contents_hash: crypto.randomUUID().replaceAll('-', '').repeat(2),
        storage_key: `${practice.schema}/${crypto.randomUUID()}`,
        size_bytes: 10,
        sha256: 'a'.repeat(64),
        patient_id: patientId,
        issued_by: practice.managerId,
        ...more,
      })
    expect(await refused(issue({ encounter_id: otherVisitId }))).toBe('issued_document_encounter_patient_fkey')
    expect(await refused(issue({ kind: 'prescription' }))).toBe('issued_document_of_check')
    expect(await refused(issue({ kind: 'invoice' }))).toBe('issued_document_of_check')
    expect(await refused(issue({ kind: 'discharge_summary' }))).toBe('issued_document_of_check')
    expect(await refused(issue({ patient_id: null }))).toBe('issued_document_of_check')
    const contents_hash = 'b'.repeat(64)
    const document = await issue({ encounter_id: visitId, contents_hash })
    expect(await refused(issue({ contents_hash }))).toBe('issued_document_contents_hash_key')

    const { rows } = await run(`select action, actor_id from ${schema}.audit_event where row_id = $1`, [document])
    expect(rows).toEqual([{ action: 'insert', actor_id: practice.managerId }])
    const now = (statement: string) => refused(run(statement, [document]))
    expect(await now(`update ${schema}.issued_document set language = 'ru' where id = $1`)).toMatch(/permission denied/)
    expect(await now(`delete from ${schema}.issued_document where id = $1`)).toMatch(/permission denied/)
  })
})
