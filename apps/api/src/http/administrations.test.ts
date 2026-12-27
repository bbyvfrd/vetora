import type {
  Administration,
  Invoice,
  NewAdministration,
  Products,
  StaffRole,
  Visit,
  VisitAdministrations,
  VisitInvoice,
} from '@vetora/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadProducts, loadServices } from '../modules/inventory/index.js'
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
  type Login,
  provisionApiPractice,
  type Received,
  receiveLot,
  startVisit,
} from '../test-support.js'

/**
 * Given in the room through the API (#46; spec #41, "Dispensing, giving and the invoice"; stories 54 to 62), seam 2: a
 * drug and a consumable given at a visit, with their stock and invoice lines, retries, the refusals, the cancel they
 * end and the matrix; and the dose calculator's part of it (#47). What the database refuses whatever the API does is src/platform/db/dispensing.test.ts.
 */
describe.skipIf(!databaseTestsEnabled())('given in the room (#46, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  const logins = {} as Record<Exclude<StaffRole, 'manager'>, Login>
  let vet: Login
  let assistant: Login
  let dog: string
  let serviceId: string
  /** Counted in ml, in ampoules, in pieces, and one that is only sold. */
  const products = { meloxicam: '', maropitant: '', syringe: '', shampoo: '' }

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'administrations.test')
    await migrator.query("select set_config('app.migration', 'administrations.test', false)")
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    for (const role of ['veterinarian', 'assistant', 'receptionist', 'groomer'] as const) {
      logins[role] = await practice.addStaff(role, [role])
    }
    vet = logins.veterinarian
    assistant = logins.assistant
    const shared = { isControlled: false, requiresPrescription: false, currency: 'AZN' as const, doses: [] }
    await loadProducts({
      migratorUrl: urls.migrator,
      practiceCode: practice.slug,
      products: [
        {
          ...shared,
          names: { az: 'Meloksikam', ru: 'Мелоксикам', en: 'Meloxicam' },
          kind: 'drug',
          stockUnit: 'ml',
          strength: '5 mg/ml',
          concentration: { amount: 5, unit: 'mg' },
          doses: [{ species: 'dog', defaultPerKg: 0.2, maxPerKg: 0.4, unit: 'mg' }],
          priceMinor: 125,
        },
        { ...shared, names: { en: 'Maropitant' }, kind: 'drug', stockUnit: 'ampoule', priceMinor: 900 },
        { ...shared, names: { en: 'Syringe' }, kind: 'consumable', stockUnit: 'piece', priceMinor: 30 },
        { ...shared, names: { en: 'Shampoo' }, kind: 'retail', stockUnit: 'piece', priceMinor: 1500 },
      ],
    })
    await loadServices({
      migratorUrl: urls.migrator,
      practiceCode: practice.slug,
      services: [{ names: { en: 'Injection' }, category: 'procedure', priceMinor: 500, currency: 'AZN' }],
    })
    const read = async <T>(path: string) => (await (await practice.request(vet, path)).json()) as T
    const listed = (await read<Products>('/products')).products
    for (const key of Object.keys(products) as (keyof typeof products)[]) {
      products[key] = listed.find((item) => item.names.en?.toLowerCase() === key)?.id as string
    }
    serviceId = (await read<{ services: { id: string }[] }>('/services')).services[0]?.id as string
    dog = (await read<{ species: { id: string; code: string }[] }>('/species')).species.find(
      (item) => item.code === 'dog',
    )?.id as string
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  const received = (product: string, lot: Partial<Received> = {}) => receiveLot(urls, practice, { product, ...lot })
  const visited = () => startVisit(practice, vet, dog)

  const onHand = async (lotId: string) =>
    Number(
      (
        await migrator.query<{ q: string }>(
          `select quantity_on_hand as q from ${ident(practice.schema)}.lot where id = $1`,
          [lotId],
        )
      ).rows[0]?.q,
    )
  const answered = async <T>(response: Response): Promise<T> => {
    expect(response.status).toBe(200)
    return (await response.json()) as T
  }
  const change = (login: Login, path: string, version: number, body?: unknown) =>
    practice.request(login, path, {
      method: body ? 'PUT' : 'POST',
      headers: { 'if-match': `"${version}"` },
      body,
    })

  const give = (visitId: string, body: NewAdministration, { id = uuidv7(), login = assistant } = {}) =>
    practice.request(login, `/visits/${visitId}/administrations/${id}`, { method: 'PUT', body })
  /** Meloxicam under the skin, from the lot: 0.4 ml unless told otherwise. */
  const meloxicam = (lotId: string, dose = 0.4, quantity = dose): NewAdministration => ({
    productId: products.meloxicam,
    lotId,
    given: { dose, route: 'subcutaneous' },
    quantity,
  })
  const givenAt = async (visitId: string, login = vet): Promise<Administration[]> =>
    (await answered<VisitAdministrations>(await practice.request(login, `/visits/${visitId}/administrations`)))
      .administrations
  const invoiceOf = async (visitId: string) =>
    (await answered<VisitInvoice>(await practice.request(vet, `/visits/${visitId}/invoice`))).invoice
  const written = async (visitId: string) => {
    const s = ident(practice.schema)
    const { rows } = await migrator.query<{ given: number; movements: number; lines: number }>(
      `select count(*)::int as given, count(m.id)::int as movements, count(i.id)::int as lines
       from ${s}.administration a
       left join ${s}.stock_movement m on m.administration_id = a.id
       left join ${s}.invoice_line i on i.administration_id = a.id
       where a.encounter_id = $1`,
      [visitId],
    )
    return rows[0]
  }
  /** Refused with the rule, nothing written of the visit. */
  async function refusedBy(response: Response, rule: string, visitId: string) {
    expect(response.status, rule).toBe(409)
    expect(await response.json()).toMatchObject({ code: rule })
    expect(await written(visitId)).toEqual({ given: 0, movements: 0, lines: 0 })
  }

  it('RX-3, HS-3: 0.4 ml leaves the bottle and is charged pro rata; part of an ampoule takes a whole one and keeps the dose; a consumable takes its quantity', async () => {
    const visit = await visited()
    const [bottle, box, syringes] = [
      await received('Meloxicam'),
      await received('Maropitant'),
      await received('Syringe'),
    ]
    expect(await givenAt(visit.id)).toEqual([])

    const first = await answered<VisitAdministrations>(await give(visit.id, meloxicam(bottle.id)))
    expect(first.administrations).toEqual([
      {
        id: expect.any(String),
        productId: products.meloxicam,
        names: { az: 'Meloksikam', ru: 'Мелоксикам', en: 'Meloxicam' },
        strength: '5 mg/ml',
        unit: 'ml',
        given: { dose: 0.4, route: 'subcutaneous', calculation: null },
        quantity: 0.4,
        batch: { number: bottle.number, expiryOn: bottle.expiryOn },
        schedule: null,
        givenBy: { id: assistant.userId, displayName: 'Staff assistant' },
        givenAt: expect.any(String),
      },
    ])
    expect(await onHand(bottle.id)).toBe(99.6)

    await answered(
      await give(visit.id, {
        productId: products.maropitant,
        lotId: box.id,
        given: { dose: 0.4, route: 'intramuscular' },
        quantity: 1,
      }),
    )
    await answered(
      await give(
        visit.id,
        { productId: products.syringe, lotId: syringes.id, given: null, quantity: 2 },
        { login: vet },
      ),
    )
    expect([await onHand(box.id), await onHand(syringes.id)]).toEqual([99, 98])
    const all = await givenAt(visit.id)
    expect(
      all.map((item) => [item.names.en, item.given?.dose ?? null, item.quantity, item.givenBy.displayName]),
    ).toEqual([
      ['Meloxicam', 0.4, 0.4, 'Staff assistant'],
      ['Maropitant', 0.4, 1, 'Staff assistant'],
      ['Syringe', null, 2, 'Staff veterinarian'],
    ])

    const draft = (await invoiceOf(visit.id)) as Invoice
    expect(draft).toMatchObject({ status: 'draft', clientId: visit.clientId, patientId: visit.patientId })
    expect(draft.lines).toMatchObject([
      {
        kind: 'administration',
        serviceId: null,
        description: { en: 'Meloxicam 5 mg/ml' },
        quantity: 0.4,
        unit: 'ml',
        batches: [{ number: bottle.number, expiryOn: bottle.expiryOn }],
        actId: expect.any(String),
        unitPriceMinor: 125,
        totalMinor: 50,
      },
      { description: { en: 'Maropitant' }, quantity: 1, unit: 'ampoule', totalMinor: 900 },
      { description: { en: 'Syringe' }, quantity: 2, unit: 'piece', totalMinor: 60 },
    ])
    expect(draft.totalMinor).toBe(1010)
  })

  it('IN-4: a charge is rounded half up to a qəpik', async () => {
    const visit = await visited()
    await answered(await give(visit.id, meloxicam((await received('Meloxicam')).id, 0.5)))
    // Half of 1.25 is 0.625.
    expect((await invoiceOf(visit.id))?.totalMinor).toBe(63)
  })

  it('its line can be neither edited nor removed, while a service beside it still can', async () => {
    const visit = await visited()
    await answered(await give(visit.id, meloxicam((await received('Meloxicam')).id)))
    const draft = (await invoiceOf(visit.id)) as Invoice
    const service = uuidv7()
    const withService = await answered<Invoice>(
      await change(vet, `/invoices/${draft.id}/lines/${service}`, draft.version, { serviceId, quantity: 1 }),
    )
    const [line] = draft.lines
    const at = `/invoices/${draft.id}/lines/${line?.id}`
    for (const refused of [
      await change(vet, `${at}/quantity`, withService.version, { quantity: 3 }),
      await change(vet, `${at}/remove`, withService.version),
    ]) {
      expect(refused.status).toBe(409)
      expect(await refused.json()).toMatchObject({ code: 'vetora.incomplete_administration' })
    }
    expect(await invoiceOf(visit.id)).toEqual(withService)
    await answered(await change(vet, `/invoices/${draft.id}/lines/${service}/remove`, withService.version))
  })

  it('Cancel visit is refused once something was given, and the draft stays', async () => {
    const visit = await visited()
    await answered(await give(visit.id, meloxicam((await received('Meloxicam')).id)))
    const { version } = await answered<Visit>(await practice.request(vet, `/visits/${visit.id}`))
    const refused = await change(vet, `/visits/${visit.id}/cancel`, version)
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ code: 'vetora.visit_has_administrations' })
    expect(await invoiceOf(visit.id)).toMatchObject({ status: 'draft' })
  })

  it('at a cancelled visit, or none, there is nothing to give to', async () => {
    const visit = await visited()
    const bottle = await received('Meloxicam')
    const { version } = await answered<Visit>(await practice.request(vet, `/visits/${visit.id}`))
    await answered(await change(vet, `/visits/${visit.id}/cancel`, version))
    for (const id of [visit.id, uuidv7()]) expect((await give(id, meloxicam(bottle.id))).status).toBe(404)
    expect(await onHand(bottle.id)).toBe(100)
  })

  it('once the invoice is issued giving is refused, and stock is unchanged', async () => {
    const visit = await visited()
    const bottle = await received('Meloxicam')
    const id = uuidv7()
    await answered(await give(visit.id, meloxicam(bottle.id), { id }))
    const draft = (await invoiceOf(visit.id)) as Invoice
    await answered(await change(vet, `/invoices/${draft.id}/issue`, draft.version))
    const refused = await give(visit.id, meloxicam(bottle.id))
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ code: 'vetora.frozen_record' })
    // What was given before is answered as given.
    await answered(await give(visit.id, meloxicam(bottle.id), { id }))
    expect(await onHand(bottle.id)).toBe(99.6)
    expect(await written(visit.id)).toEqual({ given: 1, movements: 1, lines: 1 })
  })

  it('the same again changes nothing, one after the other or both at once; its id for anything else is taken', async () => {
    const [visit, other] = [await visited(), await visited()]
    const [bottle, second] = [await received('Meloxicam'), await received('Meloxicam')]
    const id = uuidv7()
    const both = await Promise.all([1, 2, 3].map(() => give(visit.id, meloxicam(bottle.id), { id })))
    expect(both.map((response) => response.status)).toEqual([200, 200, 200])
    await answered(await give(visit.id, meloxicam(bottle.id), { id }))
    const { given, ...rest } = meloxicam(bottle.id)
    for (const [at, body] of [
      [visit.id, meloxicam(bottle.id, 0.5)],
      [visit.id, meloxicam(bottle.id, 0.4, 1)],
      [visit.id, meloxicam(second.id)],
      [visit.id, { ...rest, given: { dose: 0.4, route: 'intramuscular' } }],
      [other.id, { ...rest, given }],
    ] as [string, NewAdministration][]) {
      const refused = await give(at, body, { id })
      expect(refused.status, JSON.stringify(body)).toBe(409)
    }
    expect(await written(visit.id)).toEqual({ given: 1, movements: 1, lines: 1 })
    expect(await onHand(bottle.id)).toBe(99.6)
    // A refusal leaves no draft invoice behind.
    expect(await invoiceOf(other.id)).toBeNull()
  })

  it('RX-1: an expired lot, one put aside, another product’s and more than the lot holds are refused, naming the rule', async () => {
    const visit = await visited()
    const aside = await received('Meloxicam')
    await migrator.query(`update ${ident(practice.schema)}.lot set status = 'quarantined' where id = $1`, [aside.id])
    for (const lot of [await received('Meloxicam', { expiresIn: -1 }), aside, await received('Maropitant')]) {
      await refusedBy(await give(visit.id, meloxicam(lot.id)), 'vetora.lot_not_usable', visit.id)
    }
    const few = await received('Meloxicam', { quantity: 0.3 })
    await refusedBy(await give(visit.id, meloxicam(few.id)), 'vetora.stock_below_zero', visit.id)
  })

  it('a retail product cannot be given; a drug needs its dose and route, a consumable has neither', async () => {
    const visit = await visited()
    const [shampoo, bottle, syringes] = [
      await received('Shampoo'),
      await received('Meloxicam'),
      await received('Syringe'),
    ]
    const retail = { productId: products.shampoo, lotId: shampoo.id, given: null, quantity: 1 }
    expect((await give(visit.id, retail)).status).toBe(404)
    expect((await give(visit.id, { ...meloxicam(bottle.id), given: null })).status).toBe(400)
    const syringe = { productId: products.syringe, lotId: syringes.id, quantity: 1 }
    expect((await give(visit.id, { ...syringe, given: { dose: 1, route: 'oral' } })).status).toBe(400)
    expect(await written(visit.id)).toEqual({ given: 0, movements: 0, lines: 0 })
  })

  it('the matrix: a vet and an assistant give; a receptionist and a manager alone read, and are refused the act; a groomer is refused both', async () => {
    const visit = await visited()
    const bottle = await received('Meloxicam')
    for (const login of [vet, assistant]) await answered(await give(visit.id, meloxicam(bottle.id), { login }))
    for (const login of [logins.receptionist, practice.manager]) {
      expect((await give(visit.id, meloxicam(bottle.id), { login })).status, login.handle).toBe(403)
      expect(await givenAt(visit.id, login)).toHaveLength(2)
    }
    expect((await give(visit.id, meloxicam(bottle.id), { login: logins.groomer })).status).toBe(403)
    expect((await practice.request(logins.groomer, `/visits/${visit.id}/administrations`)).status).toBe(403)
    expect(await onHand(bottle.id)).toBe(99.2)
  })

  describe('with the dose calculator (#47)', () => {
    const weigh = async (visitId: string, value: number) =>
      answered(
        await practice.request(vet, `/visits/${visitId}/observations/${uuidv7()}`, {
          method: 'PUT',
          body: { kind: 'weight', value, unit: 'kg' },
        }),
      )
    /** 0.2 mg for each kg of what the dog weighs, of 5 mg in each ml: 0.168 ml for 4.2 kg, 0.17 as offered. */
    const worked = (lotId: string, { dose = 0.17, perKg = 0.2, shown = 0.168 } = {}): NewAdministration => ({
      ...meloxicam(lotId, dose),
      given: { dose, route: 'subcutaneous', calculation: { perKg, unit: 'mg', shown } },
    })
    const calculation = {
      weightKg: 4.2,
      perKg: 0.2,
      unit: 'mg',
      concentration: { amount: 5, unit: 'mg' },
      amount: 0.168,
    }
    const calculations = async (visitId: string) => {
      const s = ident(practice.schema)
      const { rows } = await migrator.query<{ n: number }>(
        `select count(*)::int as n from ${s}.dose_calculation d
         join ${s}.clinical_observation o on o.id = d.weight_observation_id where o.encounter_id = $1`,
        [visitId],
      )
      return rows[0]?.n
    }

    it('RX-5, PT-2: what is given keeps the weight, dose per kg, concentration and unrounded result, whatever is weighed after; a retry adds none', async () => {
      const visit = await visited()
      const bottle = await received('Meloxicam')
      await weigh(visit.id, 4.2)
      const id = uuidv7()
      const first = await answered<VisitAdministrations>(await give(visit.id, worked(bottle.id), { id }))
      expect(first.administrations[0]?.given).toEqual({ dose: 0.17, route: 'subcutaneous', calculation })
      await answered(await give(visit.id, worked(bottle.id), { id }))
      expect((await give(visit.id, meloxicam(bottle.id, 0.17), { id })).status).toBe(409)
      expect((await give(visit.id, worked(bottle.id, { perKg: 0.3, shown: 0.252 }), { id })).status).toBe(409)
      await weigh(visit.id, 3.9)
      expect((await givenAt(visit.id))[0]?.given?.calculation).toEqual(calculation)
      expect(await calculations(visit.id)).toBe(1)
    })

    it('RX-5: a dose changed after it was worked out is stored beside its calculation', async () => {
      const visit = await visited()
      const bottle = await received('Meloxicam')
      await weigh(visit.id, 4.2)
      await answered(await give(visit.id, worked(bottle.id, { dose: 0.2 })))
      expect((await givenAt(visit.id))[0]).toMatchObject({ given: { dose: 0.2, calculation }, quantity: 0.2 })
    })

    it('RX-5: a dose that cannot be worked out, or comes out otherwise than it was shown, is refused and nothing is given', async () => {
      const visit = await visited()
      const [bottle, box] = [await received('Meloxicam'), await received('Maropitant')]
      const refused = async (body: NewAdministration) => {
        expect((await give(visit.id, body)).status).toBe(409)
        expect(await written(visit.id)).toEqual({ given: 0, movements: 0, lines: 0 })
        expect(await calculations(visit.id)).toBe(0)
      }
      // Not weighed yet.
      await refused(worked(bottle.id))
      await weigh(visit.id, 4.2)
      // Ampoules with no concentration.
      await refused({ ...worked(box.id), productId: products.maropitant })
      // Shown from another weight.
      await refused(worked(bottle.id, { shown: 0.156 }))
    })

    it('RX-5: what is refused for its lot or its invoice leaves no calculation behind', async () => {
      const visit = await visited()
      await weigh(visit.id, 4.2)
      await refusedBy(
        await give(visit.id, worked((await received('Meloxicam', { expiresIn: -1 })).id)),
        'vetora.lot_not_usable',
        visit.id,
      )
      expect(await calculations(visit.id)).toBe(0)
      const bottle = await received('Meloxicam')
      const invoice = await answered<Invoice>(
        await practice.request(vet, `/invoices/${uuidv7()}`, {
          method: 'PUT',
          body: {
            visitId: visit.id,
            patientId: visit.patientId,
            clientId: visit.clientId,
            line: { id: uuidv7(), serviceId, quantity: 1 },
          },
        }),
      )
      await answered(await change(vet, `/invoices/${invoice.id}/issue`, invoice.version))
      await refusedBy(await give(visit.id, worked(bottle.id)), 'vetora.frozen_record', visit.id)
      expect(await calculations(visit.id)).toBe(0)
    })
  })
})
