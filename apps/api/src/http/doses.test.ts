import type { DoseBasis, NewDoseCalculation, NewPrescriptionLine, Prescription, Products } from '@vetora/contracts'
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
 * The dose calculator through the API (#44; spec #41, "The dose calculator"; stories 14 to 25; RX-5, PT-2, PT-3), seam
 * 2: what it starts from, and the calculation a line keeps, worked out from what the server reads. The arithmetic is
 * packages/contracts/src/dose.test.ts; what the database refuses is src/platform/db/prescriptions.test.ts.
 */

describe.skipIf(!databaseTestsEnabled())('the dose calculator (#44, seam 2)', () => {
  let urls: TestDatabaseUrls
  let practice: ApiPractice
  let migrator: TestClient
  let vet: Login
  let groomer: Login
  let cat: string
  /** The products' ids by English name. */
  const products: Record<string, string> = {}

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'doses.test')
    await migrator.query("select set_config('app.migration', 'doses.test', false)")
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    vet = await practice.addStaff('veterinarian', ['veterinarian'], { name: 'The veterinarian' })
    groomer = await practice.addStaff('groomer', ['groomer'], { name: 'The groomer' })
    const drug = {
      kind: 'drug',
      isControlled: false,
      requiresPrescription: true,
      priceMinor: 50,
      currency: 'AZN',
    } as const
    const loaded = await loadProducts({
      migratorUrl: urls.migrator,
      practiceCode: practice.slug,
      products: [
        {
          ...drug,
          names: { en: 'Meloxicam' },
          stockUnit: 'ml',
          concentration: { amount: 0.5, unit: 'mg' },
          doses: [
            { species: 'cat', defaultPerKg: 0.05, maxPerKg: 0.1, unit: 'mg' },
            { species: 'cat', route: 'subcutaneous', defaultPerKg: 200, unit: 'mcg' },
            { species: 'dog', defaultPerKg: 0.1, unit: 'mg' },
          ],
        },
        { ...drug, names: { en: 'Drops' }, stockUnit: 'ml', doses: [] },
      ],
    })
    expect(loaded).toMatchObject({ status: 'loaded', added: 2 })
    const list = (await (await practice.request(vet, '/products')).json()) as Products
    for (const product of list.products) products[product.names.en as string] = product.id
    const { species } = (await (await practice.request(vet, '/species')).json()) as {
      species: { id: string; code: string }[]
    }
    cat = species.find((item) => item.code === 'cat')?.id as string
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  const schema = () => ident(practice.schema)

  /** A new cat's visit, or another visit of the same cat. */
  async function started(of?: { clientId: string; patientId: string }) {
    const visitId = uuidv7()
    const ids = of ?? { clientId: uuidv7(), patientId: uuidv7() }
    const response = await practice.request(vet, `/visits/${visitId}`, {
      method: 'PUT',
      body: of
        ? { client: { type: 'existing', id: ids.clientId }, patient: { type: 'existing', id: ids.patientId } }
        : {
            client: {
              type: 'new',
              id: ids.clientId,
              firstName: 'Aysel',
              lastName: 'Məmmədova',
              phone: `+994 50 ${Math.floor(1_000_000 + Math.random() * 8_999_999)}`,
              preferredLanguage: 'az',
            },
            patient: {
              type: 'new',
              id: ids.patientId,
              name: 'Şəkər',
              speciesId: cat,
              sex: 'female',
              birthDateIsEstimate: false,
              isNeutered: true,
            },
          },
    })
    expect(response.status).toBe(200)
    return { ...ids, visitId }
  }
  const weigh = async (visitId: string, value: number, kind = 'weight', unit = 'kg') => {
    const response = await practice.request(vet, `/visits/${visitId}/observations/${uuidv7()}`, {
      method: 'PUT',
      body: { kind, value, unit },
    })
    expect(response.status).toBe(200)
  }
  const ask = (visitId: string, product = 'Meloxicam', login = vet) =>
    practice.request(login, `/visits/${visitId}/dose-basis?productId=${products[product]}`)
  const basis = async (visitId: string, product?: string) => (await (await ask(visitId, product)).json()) as DoseBasis

  /** The cat's usual dose per kg, and the result it was shown with. */
  const usual = (shown: number): NewDoseCalculation => ({ perKg: 0.05, unit: 'mg', shown })
  const line = (dose: number, calculation?: NewDoseCalculation, product = 'Meloxicam'): NewPrescriptionLine => ({
    productId: products[product] as string,
    dose,
    route: 'oral',
    frequency: 'once',
    days: null,
    quantity: 10,
    note: '',
    suppliedByClinic: true,
    calculation,
  })
  const create = (visitId: string, asked: object, id = uuidv7(), lineId = uuidv7()) =>
    practice.request(vet, `/prescriptions/${id}`, { method: 'PUT', body: { visitId, line: { id: lineId, ...asked } } })
  const change = (prescription: Prescription, { productId: _, ...directions }: NewPrescriptionLine) =>
    practice.request(vet, `/prescriptions/${prescription.id}/lines/${prescription.lines[0]?.id}/directions`, {
      method: 'PUT',
      headers: { 'if-match': `"${prescription.version}"` },
      body: directions,
    })
  const json = async (response: Response) => {
    expect(response.status).toBe(200)
    return (await response.json()) as Prescription
  }
  /** A line's stored calculations, oldest first. */
  const stored = async (prescription: Prescription) =>
    (
      await migrator.query<{ kg: number; per_kg: number; amount: number }>(
        `select weight_kg::float8 as kg, dose_per_kg::float8 as per_kg, result_amount::float8 as amount
         from ${schema()}.dose_calculation where prescription_line_id = $1 order by id`,
        [prescription.lines[0]?.id],
      )
    ).rows

  it('starts from the visit’s newest weight, the drug’s concentration and the species’ usual doses', async () => {
    const { visitId } = await started()
    expect((await basis(visitId)).weight).toBeNull()
    await weigh(visitId, 4.4)
    await weigh(visitId, 4.2)
    await weigh(visitId, 38.5, 'temperature', '°C')
    const { doses, ...rest } = await basis(visitId)
    expect(rest).toEqual({
      weight: { kg: 4.2, occurredAt: expect.any(String), onThisVisit: true },
      concentration: { amount: 0.5, unit: 'mg' },
    })
    expect(doses).toHaveLength(2)
    expect(doses).toEqual(
      expect.arrayContaining([
        { route: null, usualPerKg: 0.05, maxPerKg: 0.1, unit: 'mg' },
        { route: 'subcutaneous', usualPerKg: 200, maxPerKg: null, unit: 'mcg' },
      ]),
    )
    expect(await basis(visitId, 'Drops')).toMatchObject({ concentration: null, doses: [] })
  })

  it('without a weight today takes the patient’s newest with its date, never a cancelled visit’s', async () => {
    const first = await started()
    await weigh(first.visitId, 4)
    const cancelled = await started(first)
    await weigh(cancelled.visitId, 9)
    expect(
      (
        await practice.request(vet, `/visits/${cancelled.visitId}/cancel`, {
          method: 'POST',
          headers: { 'if-match': '"1"' },
        })
      ).status,
    ).toBe(200)
    const today = await started(first)
    expect((await basis(today.visitId)).weight).toMatchObject({ kg: 4, onThisVisit: false })

    // A line saved now is worked out from it too.
    const { lines } = await json(await create(today.visitId, line(0.4, usual(0.4))))
    expect(lines[0]?.calculation).toMatchObject({ weightKg: 4, amount: 0.4 })
  })

  it('RX-5: a line keeps the weight, dose per kg, concentration and unrounded result, whatever weight or concentration is sent', async () => {
    const { visitId } = await started()
    await weigh(visitId, 4.257)
    const sent = { ...usual(0.4257), weightKg: 40, kg: 40, concentration: { amount: 5, unit: 'mg' }, amount: 99 }
    const prescription = await json(
      await create(visitId, { ...line(0.43), calculation: sent, weightKg: 40, concentration: 5 }),
    )
    expect(prescription.lines[0]).toMatchObject({
      dose: 0.43,
      calculation: {
        weightKg: 4.257,
        perKg: 0.05,
        unit: 'mg',
        concentration: { amount: 0.5, unit: 'mg' },
        amount: 0.4257,
      },
    })
  })

  it('PT-2: worked out again is a new row and the newest is read; a corrected weight or a dose changed by hand leaves it', async () => {
    const { visitId } = await started()
    await weigh(visitId, 4.2)
    let prescription = await json(await create(visitId, line(0.42, usual(0.42))))
    await weigh(visitId, 3.9)
    prescription = await json(await change(prescription, line(0.4)))
    expect(prescription.lines[0]).toMatchObject({ dose: 0.4, calculation: { weightKg: 4.2, amount: 0.42 } })

    prescription = await json(await change(prescription, line(0.78, { perKg: 0.1, unit: 'mg', shown: 0.78 })))
    expect(prescription.lines[0]).toMatchObject({
      dose: 0.78,
      calculation: { weightKg: 3.9, perKg: 0.1, amount: 0.78 },
    })
    expect(await stored(prescription)).toEqual([
      { kg: 4.2, per_kg: 0.05, amount: 0.42 },
      { kg: 3.9, per_kg: 0.1, amount: 0.78 },
    ])
  })

  it('a dose typed without the calculator keeps none; a retry adds none, and one with another dose per kg is refused', async () => {
    const { visitId } = await started()
    await weigh(visitId, 4.2)
    expect((await json(await create(visitId, line(1), uuidv7()))).lines[0]?.calculation).toBeNull()

    const other = await started()
    await weigh(other.visitId, 4.2)
    const ids = [uuidv7(), uuidv7()] as const
    const prescription = await json(await create(other.visitId, line(0.42, usual(0.42)), ...ids))
    expect(await json(await create(other.visitId, line(0.42, usual(0.42)), ...ids))).toEqual(prescription)
    expect((await create(other.visitId, line(0.42, { perKg: 0.06, unit: 'mg', shown: 0.504 }), ...ids)).status).toBe(
      409,
    )
    expect((await create(other.visitId, line(0.42), ...ids)).status).toBe(409)
    expect(await stored(prescription)).toHaveLength(1)
  })

  it('a dose that cannot be worked out is refused and writes nothing: no weight, no concentration, units that do not match', async () => {
    const { visitId } = await started()
    expect((await create(visitId, line(0.42, usual(0.42)))).status).toBe(409)
    await weigh(visitId, 4.2)
    expect((await create(visitId, line(0.42, usual(0.42), 'Drops'))).status).toBe(409)
    expect((await create(visitId, line(0.42, { perKg: 10, unit: 'iu', shown: 84 }))).status).toBe(409)
    const read = await practice.request(vet, `/visits/${visitId}/prescriptions`)
    expect(await read.json()).toEqual({ prescriptions: [] })
  })

  it('a dose shown from a weight a colleague has since replaced is refused and writes nothing, and saves once it is worked out again', async () => {
    const { visitId } = await started()
    await weigh(visitId, 4.2)
    const shownBefore = line(0.42, usual(0.42))
    await weigh(visitId, 3.9)
    expect((await create(visitId, shownBefore)).status).toBe(409)
    const prescription = await json(await create(visitId, line(0.39, usual(0.39))))

    await weigh(visitId, 4)
    expect((await change(prescription, line(0.39, usual(0.39)))).status).toBe(409)
    expect(await stored(prescription)).toEqual([{ kg: 3.9, per_kg: 0.05, amount: 0.39 }])
    const changed = await json(await change(prescription, line(0.4, usual(0.4))))
    expect(changed.lines[0]).toMatchObject({ dose: 0.4, calculation: { weightKg: 4, amount: 0.4 } })
  })

  it('a groomer, an unknown visit and an unknown product are refused', async () => {
    const { visitId } = await started()
    expect((await ask(visitId, 'Meloxicam', groomer)).status).toBe(403)
    expect((await ask(uuidv7())).status).toBe(404)
    expect((await practice.request(vet, `/visits/${visitId}/dose-basis?productId=${uuidv7()}`)).status).toBe(404)
  })
})
