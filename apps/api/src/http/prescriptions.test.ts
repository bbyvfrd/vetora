import type { NewPrescriptionLine, Prescription, Products, StaffRole, VisitPrescriptions } from '@vetora/contracts'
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
import { type ApiPractice, type Login, provisionApiPractice } from '../test-support.js'

/**
 * A visit's prescriptions through the API (#43; spec #41, "Prescription behaviour"; stories 23, 26 to 40, 71 and 72),
 * seam 2: the products the search reads, the draft with its lines, Issue prescription with the care relationship it
 * renews, Cancel prescription, Cancel visit with each, a completed and a cancelled visit, retries, stale versions, and
 * the matrix. What the database refuses whatever the API does is src/platform/db/prescriptions.test.ts.
 */
describe.skipIf(!databaseTestsEnabled())("a visit's prescriptions (#43, seam 2)", () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  const logins = {} as Record<Exclude<StaffRole, 'manager'>, Login>
  let vet: Login
  let dog: string
  /** The products' ids by English name. */
  const products = { amoxicillin: '', meloxicam: '', syringe: '' }

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'prescriptions.test')
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    for (const role of ['veterinarian', 'assistant', 'receptionist', 'groomer'] as const) {
      logins[role] = await practice.addStaff(role, [role], { name: `The ${role}` })
    }
    vet = logins.veterinarian
    const common = { isControlled: false, requiresPrescription: true, priceMinor: 50, currency: 'AZN' } as const
    const loaded = await loadProducts({
      migratorUrl: urls.migrator,
      practiceCode: practice.slug,
      products: [
        {
          ...common,
          names: { az: 'Amoksisillin', ru: 'Амоксициллин', en: 'Amoxicillin' },
          kind: 'drug',
          stockUnit: 'tablet',
          packSize: 10,
          strength: '250 mg',
          doses: [],
        },
        { ...common, names: { en: 'Meloxicam' }, kind: 'drug', stockUnit: 'ml', doses: [] },
        { ...common, names: { en: 'Syringe' }, kind: 'consumable', stockUnit: 'piece', doses: [] },
      ],
    })
    expect(loaded).toMatchObject({ status: 'loaded', added: 3 })
    const list = (await (await practice.request(logins.receptionist, '/products')).json()) as Products
    expect(list.products[0]).toEqual({
      id: expect.any(String),
      isControlled: false,
      names: { az: 'Amoksisillin', ru: 'Амоксициллин', en: 'Amoxicillin' },
      kind: 'drug',
      stockUnit: 'tablet',
      packSize: 10,
      strength: '250 mg',
    })
    for (const key of ['amoxicillin', 'meloxicam', 'syringe'] as const) {
      products[key] = list.products.find((item) => item.names.en?.toLowerCase() === key)?.id as string
    }
    const species = (await (await practice.request(vet, '/species')).json()) as {
      species: { id: string; code: string }[]
    }
    dog = species.species.find((item) => item.code === 'dog')?.id as string
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  const schema = () => ident(practice.schema)
  const ifMatch = (version: number) => ({ 'if-match': `"${version}"` })

  /** A visit started by the vet for a new client and dog, a reason written so it can be completed; its id. */
  async function started() {
    const visitId = uuidv7()
    const response = await practice.request(vet, `/visits/${visitId}`, {
      method: 'PUT',
      body: {
        client: {
          type: 'new',
          id: uuidv7(),
          firstName: 'Aysel',
          lastName: 'Məmmədova',
          phone: `+994 50 ${Math.floor(1_000_000 + Math.random() * 8_999_999)}`,
          preferredLanguage: 'az',
        },
        patient: {
          type: 'new',
          id: uuidv7(),
          name: 'Şəkər',
          speciesId: dog,
          sex: 'female',
          birthDateIsEstimate: false,
          isNeutered: true,
        },
      },
    })
    expect(response.status).toBe(200)
    return visitId
  }

  const amoxicillin = (): NewPrescriptionLine => ({
    productId: products.amoxicillin,
    dose: 1,
    route: 'oral',
    frequency: 'twice_a_day',
    days: 7,
    quantity: 14,
    note: 'with food',
    suppliedByClinic: true,
  })

  type Ids = { id?: string; lineId?: string; login?: Login; line?: NewPrescriptionLine }
  const create = (visitId: string, { id = uuidv7(), lineId = uuidv7(), login = vet, line = amoxicillin() }: Ids = {}) =>
    practice.request(login, `/prescriptions/${id}`, { method: 'PUT', body: { visitId, line: { id: lineId, ...line } } })
  const send = (
    prescription: Prescription,
    path: string,
    { method = 'POST', body, login = vet }: { method?: 'POST' | 'PUT'; body?: unknown; login?: Login } = {},
  ) =>
    practice.request(login, `/prescriptions/${prescription.id}${path}`, {
      method,
      headers: ifMatch(prescription.version),
      body,
    })
  const add = (prescription: Prescription, lineId = uuidv7(), line = amoxicillin()) =>
    send(prescription, `/lines/${lineId}`, { method: 'PUT', body: line })
  const cancelVisit = (visitId: string, version = 1) =>
    practice.request(vet, `/visits/${visitId}/cancel`, { method: 'POST', headers: ifMatch(version) })
  const json = async (response: Response) => {
    expect(response.status).toBe(200)
    return (await response.json()) as Prescription
  }
  const ofVisit = async (visitId: string, login = vet) =>
    ((await (await practice.request(login, `/visits/${visitId}/prescriptions`)).json()) as VisitPrescriptions)
      .prescriptions
  const issued = async (visitId: string) => json(await send(await json(await create(visitId)), '/issue'))

  /** The care relationships of the visit's patient. */
  const relationships = async (visitId: string) =>
    (
      await migrator.query<{ id: string; lapses_at: Date }>(
        `select r.id, r.lapses_at from ${schema()}.care_relationship r
         join ${schema()}.encounter e on e.patient_id = r.patient_id where e.id = $1`,
        [visitId],
      )
    ).rows

  it('writes a draft line by line, changes and removes one, and issues it: read by the visit with its directions, the vet its prescriber', async () => {
    const visitId = await started()
    const lineId = uuidv7()
    let prescription = await json(await create(visitId, { lineId }))
    expect(prescription).toMatchObject({
      visitId,
      status: 'draft',
      version: 1,
      prescriber: { id: vet.userId, displayName: 'The veterinarian' },
      issuedAt: null,
      lines: [
        {
          ...amoxicillin(),
          id: lineId,
          names: { az: 'Amoksisillin', ru: 'Амоксициллин', en: 'Amoxicillin' },
          strength: '250 mg',
          unit: 'tablet',
        },
      ],
    })

    const second = uuidv7()
    const toBuy = { ...amoxicillin(), productId: products.meloxicam, dose: 0.4, suppliedByClinic: false }
    prescription = await json(await add(prescription, second, toBuy))
    expect(prescription.lines.map((line) => [line.names.en, line.unit, line.suppliedByClinic])).toEqual([
      ['Amoxicillin', 'tablet', true],
      ['Meloxicam', 'ml', false],
    ])
    const { productId: _, ...directions } = amoxicillin()
    prescription = await json(
      await send(prescription, `/lines/${lineId}/directions`, {
        method: 'PUT',
        body: { ...directions, dose: 0.5, frequency: 'once', days: null, quantity: 1, note: '' },
      }),
    )
    expect(prescription.lines[0]).toMatchObject({ dose: 0.5, frequency: 'once', days: null, quantity: 1, note: '' })

    prescription = await json(await send(prescription, `/lines/${second}/remove`))
    expect(prescription.lines.map((line) => line.id)).toEqual([lineId])
    // It cannot be changed or restored, and its row stays.
    expect((await send(prescription, `/lines/${second}/remove`)).status).toBe(404)
    const kept = await migrator.query(
      `select removed_at is not null as removed from ${schema()}.prescription_line where id = $1`,
      [second],
    )
    expect(kept.rows).toEqual([{ removed: true }])

    prescription = await json(await send(prescription, '/issue'))
    expect(prescription).toMatchObject({ status: 'issued', version: 5, issuedAt: expect.any(String) })
    expect(await ofVisit(visitId, logins.receptionist)).toEqual([prescription])
  })

  it('CR-4, AC-14: issuing creates the care relationship, moves its lapse later the next time, and a refused issue leaves it as it was', async () => {
    const visitId = await started()
    let first = await json(await create(visitId))
    const [line] = first.lines
    first = await json(await send(first, `/lines/${line?.id}/remove`))

    const refused = await send(first, '/issue')
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ code: 'vetora.prescription_line_required' })
    expect(await relationships(visitId)).toEqual([])

    await json(await send(await json(await add(first)), '/issue'))
    const [created] = await relationships(visitId)
    expect(created?.lapses_at.getTime()).toBeGreaterThan(Date.now())

    const second = await json(await create(visitId))
    expect((await send({ ...second, version: 9 }, '/issue')).status).toBe(412)
    expect(await relationships(visitId)).toEqual([created])
    await json(await send(second, '/issue'))
    const [renewed, ...more] = await relationships(visitId)
    expect(more).toEqual([])
    expect(renewed?.id).toBe(created?.id)
    expect(renewed?.lapses_at.getTime()).toBeGreaterThan(created?.lapses_at.getTime() as number)
  })

  it('RX-2: issued, every change is refused as frozen; it is cancelled once with a reason, and another can be written', async () => {
    const visitId = await started()
    const draft = await json(await create(visitId))
    expect((await send(draft, '/cancel', { body: { reason: 'Changed my mind' } })).status).toBe(409)
    const prescription = await json(await send(draft, '/issue'))
    const line = prescription.lines[0]?.id
    const { productId: _, ...directions } = amoxicillin()

    for (const [what, response] of [
      ['issue', await send(prescription, '/issue')],
      ['add', await add(prescription)],
      ['change', await send(prescription, `/lines/${line}/directions`, { method: 'PUT', body: directions })],
      ['remove', await send(prescription, `/lines/${line}/remove`)],
    ] as const) {
      expect(response.status, what).toBe(409)
      expect(await response.json(), what).toMatchObject({ code: 'vetora.frozen_record' })
    }

    expect((await send(prescription, '/cancel', { body: { reason: '  ' } })).status).toBe(400)
    const cancelled = await json(await send(prescription, '/cancel', { body: { reason: 'Wrong medicine' } }))
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelReason: 'Wrong medicine' })
    const again = await send(cancelled, '/cancel', { body: { reason: 'Again' } })
    expect(await again.json()).toMatchObject({ status: 409, code: 'vetora.frozen_record' })

    const another = await json(await create(visitId))
    expect((await ofVisit(visitId)).map((item) => [item.id, item.status])).toEqual([
      [cancelled.id, 'cancelled'],
      [another.id, 'draft'],
    ])
  })

  it('Cancel visit cancels a draft prescription with the visit, is refused by an issued one and changes nothing, and goes through once that is cancelled', async () => {
    const visitId = await started()
    const statuses = async () =>
      (
        await migrator.query<{ visit: string; prescription: string }>(
          `select e.status as visit, p.status as prescription from ${schema()}.encounter e
           join ${schema()}.prescription p on p.encounter_id = e.id where e.id = $1 order by p.created_at`,
          [visitId],
        )
      ).rows
    const prescription = await issued(visitId)
    await json(await create(visitId))

    const refused = await cancelVisit(visitId)
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ code: 'vetora.visit_has_medicines' })
    expect(await statuses()).toEqual([
      { visit: 'draft', prescription: 'issued' },
      { visit: 'draft', prescription: 'draft' },
    ])

    await json(await send(prescription, '/cancel', { body: { reason: 'Opened by mistake' } }))
    expect((await cancelVisit(visitId, 7)).status).toBe(412)
    expect((await cancelVisit(visitId)).status).toBe(200)
    expect(await statuses()).toEqual([
      { visit: 'discarded', prescription: 'cancelled' },
      { visit: 'discarded', prescription: 'cancelled' },
    ])
    // The draft was never issued, so it is not read back.
    expect((await ofVisit(visitId)).map((item) => item.id)).toEqual([prescription.id])
  })

  it('a completed visit takes a new prescription and issues it; a cancelled visit refuses one', async () => {
    const completed = await started()
    const note = { anamnesis: '', examination: '', diagnosis: '', treatment: '', recommendations: '' }
    await practice.request(vet, `/visits/${completed}/note`, {
      method: 'PUT',
      headers: ifMatch(1),
      body: { ...note, reasonForVisit: 'Not eating' },
    })
    const done = await practice.request(vet, `/visits/${completed}/complete`, { method: 'POST', headers: ifMatch(2) })
    expect(done.status).toBe(200)
    expect((await issued(completed)).status).toBe('issued')

    const cancelled = await started()
    expect((await cancelVisit(cancelled)).status).toBe(200)
    expect((await create(cancelled)).status).toBe(404)
  })

  it('retries change nothing: one prescription and one line; a stale version answers 412, another’s id and a second draft 409', async () => {
    const visitId = await started()
    const ids = { id: uuidv7(), lineId: uuidv7() }
    const first = await json(await create(visitId, ids))
    expect(await json(await create(visitId, ids))).toEqual(first)
    const added = uuidv7()
    const withLine = await json(await add(first, added))
    expect(await json(await add(first, added))).toEqual(withLine)
    expect(withLine.lines).toHaveLength(2)
    expect(await ofVisit(visitId)).toEqual([withLine])

    expect((await add(first)).status).toBe(412)
    expect((await send(first, `/lines/${added}/remove`)).status).toBe(412)
    expect((await send(first, '/issue')).status).toBe(412)

    expect((await create(visitId)).status).toBe(409)
    const elsewhere = await started()
    expect((await create(elsewhere, { id: ids.id })).status).toBe(409)
    expect((await create(elsewhere, { lineId: added })).status).toBe(409)
    expect((await create(elsewhere)).status).toBe(200)
  })

  it('the same ids with other directions are refused, never answered as if they were stored', async () => {
    const visitId = await started()
    const ids = { id: uuidv7(), lineId: uuidv7() }
    const first = await json(await create(visitId, ids))
    const corrected = { ...amoxicillin(), dose: 0.5, quantity: 7 }
    expect((await create(visitId, { ...ids, line: corrected })).status).toBe(409)
    expect((await create(visitId, { id: ids.id })).status).toBe(409)

    const added = uuidv7()
    const withLine = await json(await add(first, added))
    expect((await add(first, added, corrected)).status).toBe(409)
    expect((await add(withLine, added, { ...amoxicillin(), productId: products.meloxicam })).status).toBe(409)
    expect(await ofVisit(visitId)).toEqual([withLine])
  })

  it('takes a drug among the active products only, days unless it is given once, and a note Postgres can store', async () => {
    const visitId = await started()
    for (const productId of [uuidv7(), products.syringe]) {
      expect((await create(visitId, { line: { ...amoxicillin(), productId } })).status).toBe(404)
    }
    const undated = await create(visitId, { line: { ...amoxicillin(), days: null } })
    expect(undated.status).toBe(400)
    const unstorable = await create(visitId, { line: { ...amoxicillin(), note: 'yeməklə\u0000' } })
    expect(unstorable.status).toBe(400)
    expect(await ofVisit(visitId)).toEqual([])
  })

  it('the matrix: an assistant, a receptionist and a manager read and are refused every change; a groomer is refused the read', async () => {
    const visitId = await started()
    const draft = await json(await create(visitId))
    const line = draft.lines[0]?.id
    for (const login of [logins.assistant, logins.receptionist, practice.manager]) {
      expect(await ofVisit(visitId, login)).toEqual([draft])
      expect((await practice.request(login, '/products')).status).toBe(200)
      const { productId: _, ...directions } = amoxicillin()
      for (const [what, response] of [
        ['create', await create(visitId, { login })],
        ['add', await send(draft, `/lines/${uuidv7()}`, { method: 'PUT', body: amoxicillin(), login })],
        ['change', await send(draft, `/lines/${line}/directions`, { method: 'PUT', body: directions, login })],
        ['remove', await send(draft, `/lines/${line}/remove`, { login })],
        ['issue', await send(draft, '/issue', { login })],
        ['cancel', await send(draft, '/cancel', { body: { reason: 'No' }, login })],
      ] as const) {
        expect(response.status, `${login.handle}: ${what}`).toBe(403)
      }
    }
    for (const path of ['/products', `/visits/${visitId}/prescriptions`]) {
      expect((await practice.request(logins.groomer, path)).status, path).toBe(403)
    }
    expect(await ofVisit(visitId)).toEqual([draft])
  })
})
