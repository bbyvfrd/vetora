import type { Invoice, ListedProducts, ListedServices, NewProduct, NewService } from '@vetora/contracts'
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
import { type ApiPractice, type Login, provisionApiPractice, receiveLot, startVisit } from '../test-support.js'

describe.skipIf(!databaseTestsEnabled())('the price list, kept by the manager (#105, #106; seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  let vet: Login
  let dog: string
  let cat: string

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'price-list.test')
    practice = await provisionApiPractice(urls)
    vet = await practice.addStaff('leyla', ['veterinarian'])
    const { species } = (await (await practice.request(vet, '/species')).json()) as {
      species: { id: string; code: string }[]
    }
    const idOf = (code: string) => species.find((one) => one.code === code)?.id as string
    dog = idOf('dog')
    cat = idOf('cat')
  }, 30_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  type Kind = 'services' | 'products'
  const add = (kind: Kind, body: object, id = uuidv7()) =>
    practice.request(practice.manager, `/price-list/${kind}/${id}`, { method: 'PUT', body })
  const change = (kind: Kind, { id, version }: { id: string; version: number }, body: object) =>
    practice.request(practice.manager, `/price-list/${kind}/${id}/details`, {
      method: 'PUT',
      body,
      headers: { 'if-match': `"${version}"` },
    })
  const services = async () =>
    ((await (await practice.request(practice.manager, '/price-list/services')).json()) as ListedServices).services
  const products = async () =>
    ((await (await practice.request(practice.manager, '/price-list/products')).json()) as ListedProducts).products
  const one = <Row extends { id: string }>(rows: Row[], id: string) => rows.find((row) => row.id === id) as Row

  const names = (az: string) => ({ az, ru: null, en: null })
  const consultation: NewService = { names: names('Müayinə'), category: 'consultation', priceMinor: 2500 }

  it('adds a service, which is on the price list at once; the same again changes nothing (story 12)', async () => {
    const id = uuidv7()
    const added = await add('services', { ...consultation, names: { az: ' Müayinə ', ru: 'Осмотр', en: null } }, id)

    expect(added.status).toBe(200)
    expect(one(((await added.json()) as ListedServices).services, id)).toEqual({
      id,
      names: { az: 'Müayinə', ru: 'Осмотр', en: null },
      category: 'consultation',
      priceMinor: 2500,
      currency: 'AZN',
      active: true,
      version: 1,
    })
    expect(
      (await add('services', { ...consultation, names: { az: 'Müayinə', ru: 'Осмотр', en: null } }, id)).status,
    ).toBe(200)
    expect(one(await services(), id).version).toBe(1)
    expect((await add('services', { ...consultation, names: names('Başqa') }, id)).status).toBe(409)
    const audit = await migrator.query(
      `select actor_id from ${ident(practice.schema)}.audit_event where table_name = 'service' and row_id = $1`,
      [id],
    )
    expect(audit.rows).toEqual([{ actor_id: practice.manager.userId }])
  })

  it('refuses a second service of the same name in one language, letter case and spaces aside', async () => {
    await add('services', { ...consultation, names: names('Tikişin sökülməsi') })
    const again = await add('services', {
      ...consultation,
      names: { az: 'TİKİŞİN  sökülməsi', ru: null, en: 'Stitches' },
    })
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ errors: [{ path: ['names', 'az'], code: 'name_taken' }] })
  })

  it('a new price is on the next line and changes none there is, a draft’s either; off the list, it can be added no more (story 11; IN-4)', async () => {
    const id = uuidv7()
    await add('services', { ...consultation, names: names('Peyvənd') }, id)
    const { id: visitId, patientId, clientId } = await startVisit(practice, vet, dog)
    const invoiceId = uuidv7()
    const addLine = async (version?: number) =>
      practice.request(vet, `/invoices/${invoiceId}${version ? `/lines/${uuidv7()}` : ''}`, {
        method: 'PUT',
        body: version
          ? { serviceId: id, quantity: 1 }
          : { visitId, patientId, clientId, line: { id: uuidv7(), serviceId: id, quantity: 1 } },
        headers: version ? { 'if-match': `"${version}"` } : {},
      })
    const first = (await (await addLine()).json()) as Invoice
    expect(first.lines.map(({ unitPriceMinor }) => unitPriceMinor)).toEqual([2500])

    const dearer = { ...consultation, names: names('Peyvənd vurulması'), priceMinor: 3000, active: true }
    expect((await change('services', one(await services(), id), dearer)).status).toBe(200)

    const second = (await (await addLine(first.version)).json()) as Invoice
    expect(second.lines.map(({ unitPriceMinor }) => unitPriceMinor)).toEqual([2500, 3000])
    expect(second.lines[0]?.description.az).toBe('Peyvənd')

    const off = await change('services', one(await services(), id), { ...dearer, active: false })
    expect(off.status).toBe(200)
    const offered = (await (await practice.request(vet, '/services')).json()) as { services: { id: string }[] }
    expect(offered.services.map((service) => service.id)).not.toContain(id)
    expect((await addLine(second.version)).status).toBe(404)
    expect((await change('services', { id, version: 1 }, dearer)).status).toBe(412)
    expect((await change('services', { id: uuidv7(), version: 1 }, { ...dearer, names: names('Yoxdur') })).status).toBe(
      404,
    )
  })

  const meloxicam = (): NewProduct => ({
    names: { az: 'Meloksikam', ru: 'Мелоксикам', en: null },
    kind: 'drug',
    stockUnit: 'ml',
    packSize: 10,
    strength: '0,5 mq/ml',
    concentration: { amount: 0.5, unit: 'mg' },
    isControlled: false,
    requiresPrescription: true,
    priceMinor: 120,
    minStock: 20,
    doses: [
      { speciesId: dog, route: 'oral', usualPerKg: 0.1, maxPerKg: 0.2, unit: 'mg' },
      { speciesId: cat, route: null, usualPerKg: 0.05, maxPerKg: null, unit: 'mg' },
    ],
  })

  it('adds a product with its doses and changes them; one taken off comes back when it is written again (stories 12 and 13; PT-3)', async () => {
    const id = uuidv7()
    expect((await add('products', meloxicam(), id)).status).toBe(200)
    expect((await add('products', meloxicam(), id)).status).toBe(200)
    const added = one(await products(), id)
    expect(added).toEqual({ ...meloxicam(), id, currency: 'AZN', active: true, version: 1, inUse: false })

    const { id: visitId } = await startVisit(practice, vet, dog)
    /** What the dose calculator starts from. */
    const usual = async () => {
      const basis = await practice.request(vet, `/visits/${visitId}/dose-basis?productId=${id}`)
      return ((await basis.json()) as { doses: { usualPerKg: number }[] }).doses.map(({ usualPerKg }) => usualPerKg)
    }
    expect(await usual()).toEqual([0.1])

    // The same again changes nothing, and with other doses it is something else.
    expect((await add('products', meloxicam(), id)).status).toBe(200)
    expect((await add('products', { ...meloxicam(), doses: [] }, id)).status).toBe(409)
    expect(one(await products(), id)).toMatchObject({ doses: meloxicam().doses, version: 1 })
    const [oral] = meloxicam().doses
    if (!oral) throw new Error('no dose')
    const higher = { ...oral, usualPerKg: 0.15 }
    const changed = await change('products', added, { ...meloxicam(), doses: [higher], active: true })
    expect(changed.status).toBe(200)
    expect(one(await products(), id)).toMatchObject({ doses: [higher], version: 2 })
    expect(await usual()).toEqual([0.15])
    await change('products', { id, version: 2 }, { ...meloxicam(), active: true })
    expect(one(await products(), id).doses).toEqual(meloxicam().doses)
    const rows = await migrator.query(
      `select count(*)::int as doses from ${ident(practice.schema)}.product_species_dose where product_id = $1`,
      [id],
    )
    expect(rows.rows).toEqual([{ doses: 2 }])
  })

  it('keeps the stock unit and whether it is controlled once the product is in use, and the rest can change (RX-4)', async () => {
    const id = uuidv7()
    const ketamine = { ...meloxicam(), names: names('Ketamin'), isControlled: true, doses: [] }
    await add('products', ketamine, id)
    await receiveLot(urls, practice, { product: 'Ketamin' })
    const inUse = one(await products(), id)
    expect(inUse.inUse).toBe(true)

    const other = await change('products', inUse, { ...ketamine, stockUnit: 'ampoule', active: true })
    expect(other.status).toBe(409)
    expect(await other.json()).toMatchObject({ code: 'vetora.frozen_record' })
    expect((await change('products', inUse, { ...ketamine, isControlled: false, active: true })).status).toBe(409)
    expect(
      (await change('products', inUse, { ...ketamine, priceMinor: 900, minStock: null, active: true })).status,
    ).toBe(200)
  })

  it.each([
    ['a controlled product that needs no prescription', () => ({ isControlled: true, requiresPrescription: false })],
    ['no name at all', () => ({ names: { az: null, ru: null, en: null } })],
    ['a highest dose below the usual', () => ({ doses: [{ ...meloxicam().doses[0], maxPerKg: 0.01 }] })],
    ['two doses for one species and route', () => ({ doses: [meloxicam().doses[0], meloxicam().doses[0]] })],
    ['a price below nothing', () => ({ priceMinor: -1 })],
  ])('refuses %s', async (_, wrong) => {
    expect((await add('products', { ...meloxicam(), names: names('Yeni'), ...wrong() })).status).toBe(400)
  })

  it('refuses a dose for a species the practice does not have, and a name that is taken', async () => {
    const unknown = { speciesId: uuidv7(), route: null, usualPerKg: 1, maxPerKg: null, unit: 'mg' }
    expect((await add('products', { ...meloxicam(), names: names('Yeni'), doses: [unknown] })).status).toBe(404)
    await add('products', { ...meloxicam(), names: names('Sarğı') })
    expect((await add('products', { ...meloxicam(), names: names('sarğı') })).status).toBe(409)
  })

  it('is the manager’s alone', async () => {
    for (const kind of ['services', 'products'] as const) {
      expect((await practice.request(vet, `/price-list/${kind}`)).status).toBe(403)
    }
    const asked = await practice.request(vet, `/price-list/services/${uuidv7()}`, {
      method: 'PUT',
      body: consultation,
    })
    expect(asked.status).toBe(403)
  })
})
