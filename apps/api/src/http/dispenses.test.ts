import type { Invoice, Prescription, Products, StaffRole, UsableLots, VisitInvoice } from '@vetora/contracts'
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
  dateInBaku,
  type Login,
  provisionApiPractice,
  type Received,
  receiveLot,
  startVisit,
} from '../test-support.js'

/**
 * Dispensing through the API (#45; spec #41, "Dispensing, giving and the invoice"; stories 41 to 53), seam 2: the lots
 * offered, a dispense with its stock and its invoice line, the visit's invoice made, added to and issued, retries, the
 * refusals and the matrix. What the database refuses whatever the API does is src/platform/db/dispensing.test.ts.
 */
describe.skipIf(!databaseTestsEnabled())('dispensing from a lot (#45, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  const logins = {} as Record<Exclude<StaffRole, 'manager'>, Login>
  let vet: Login
  let desk: Login
  let dog: string
  let serviceId: string
  const products = { amoxicillin: '', meloxicam: '', ketamine: '' }
  const schema = () => ident(practice.schema)

  const load = (priceMinor: number, practiceCode = practice.slug) =>
    loadProducts({
      migratorUrl: urls.migrator,
      practiceCode,
      products: [
        {
          names: { az: 'Amoksisillin', ru: 'Амоксициллин', en: 'Amoxicillin' },
          kind: 'drug',
          stockUnit: 'tablet',
          strength: '250 mg',
          isControlled: false,
          requiresPrescription: true,
          priceMinor,
          currency: 'AZN',
          doses: [],
        },
        {
          names: { en: 'Meloxicam' },
          kind: 'drug',
          stockUnit: 'ml',
          isControlled: false,
          requiresPrescription: true,
          priceMinor: 120,
          currency: 'AZN',
          doses: [],
        },
        {
          names: { en: 'Ketamine' },
          kind: 'drug',
          stockUnit: 'tablet',
          isControlled: true,
          requiresPrescription: true,
          priceMinor: 300,
          currency: 'AZN',
          doses: [],
        },
      ],
    })

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'dispenses.test')
    await migrator.query("select set_config('app.migration', 'dispenses.test', false)")
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    for (const role of ['veterinarian', 'assistant', 'receptionist', 'groomer'] as const) {
      logins[role] = await practice.addStaff(role, [role])
    }
    vet = logins.veterinarian
    desk = logins.receptionist
    expect(await load(50)).toMatchObject({ status: 'loaded', added: 3 })
    await loadServices({
      migratorUrl: urls.migrator,
      practiceCode: practice.slug,
      services: [{ names: { en: 'Consultation' }, category: 'consultation', priceMinor: 2500, currency: 'AZN' }],
    })
    const read = async <T>(path: string) => (await (await practice.request(vet, path)).json()) as T
    const listed = (await read<Products>('/products')).products
    for (const key of ['amoxicillin', 'meloxicam', 'ketamine'] as const) {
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

  /** A batch received into the Store, expiring in 30 days with 100 on hand unless told otherwise. */
  const received = ({
    product = 'Amoxicillin',
    by = practice,
    ...lot
  }: Partial<Received> & { by?: ApiPractice } = {}) => receiveLot(urls, by, { product, ...lot })

  const onHand = async (lotId: string) =>
    Number(
      (await migrator.query<{ q: string }>(`select quantity_on_hand as q from ${schema()}.lot where id = $1`, [lotId]))
        .rows[0]?.q,
    )

  const answered = async <T>(response: Response): Promise<T> => {
    expect(response.status).toBe(200)
    return (await response.json()) as T
  }
  const ifMatch = (version: number) => ({ 'if-match': `"${version}"` })

  /** A visit of a new client and dog with an issued prescription of 14 Amoxicillin, supplied by the clinic unless told otherwise. */
  async function prescribed({ suppliedByClinic = true, issue = true, productId = products.amoxicillin } = {}) {
    const visit = await startVisit(practice, vet, dog)
    const id = uuidv7()
    let prescription = await answered<Prescription>(
      await practice.request(vet, `/prescriptions/${id}`, {
        method: 'PUT',
        body: {
          visitId: visit.id,
          line: {
            id: uuidv7(),
            productId,
            dose: 1,
            route: 'oral',
            frequency: 'twice_a_day',
            days: 7,
            quantity: 14,
            note: '',
            suppliedByClinic,
          },
        },
      }),
    )
    if (issue) prescription = await answered(await change(`/prescriptions/${id}/issue`, prescription.version))
    return { visit, prescription, id, lineId: prescription.lines[0]?.id as string }
  }

  const change = (path: string, version: number, options: { method?: 'POST' | 'PUT'; body?: unknown } = {}) =>
    practice.request(vet, path, { method: 'POST', headers: ifMatch(version), ...options })

  type Line = { id: string; lineId: string }
  const dispense = (
    { id, lineId }: Line,
    lotId: string,
    quantity: number,
    { login = desk, dispenseId = uuidv7(), location = practice.locationId } = {},
  ) =>
    practice.request(login, `/prescriptions/${id}/lines/${lineId}/dispenses/${dispenseId}`, {
      method: 'PUT',
      body: { lotId, quantity },
      location,
    })

  const invoiceOf = async (visitId: string) =>
    (await answered<VisitInvoice>(await practice.request(desk, `/visits/${visitId}/invoice`))).invoice
  const written = async (lineId: string) => {
    const { rows } = await migrator.query<{ events: number; movements: number; lines: number }>(
      `select count(*)::int as events, count(m.id)::int as movements, count(i.id)::int as lines
       from ${schema()}.dispense_event d
       left join ${schema()}.stock_movement m on m.dispense_event_id = d.id
       left join ${schema()}.invoice_line i on i.dispense_event_id = d.id
       where d.prescription_line_id = $1`,
      [lineId],
    )
    return rows[0]
  }

  /** Refused with the rule, nothing written of the line. */
  async function refusedBy(response: Response, rule: string, lineId: string) {
    expect(response.status, rule).toBe(409)
    expect(await response.json()).toMatchObject({ code: rule })
    expect(await written(lineId)).toEqual({ events: 0, movements: 0, lines: 0 })
  }

  it('AC-3: a receptionist dispenses in two parts: the stock goes down, the draft invoice is made and then added to, each line with its batch', async () => {
    const line = await prescribed()
    const batch = await received()
    expect(line.prescription.lines[0]?.dispensed).toBe(0)
    expect(await invoiceOf(line.visit.id)).toBeNull()

    const first = await answered<Prescription>(await dispense(line, batch.id, 4))
    expect(first).toEqual({ ...line.prescription, lines: [{ ...line.prescription.lines[0], dispensed: 4 }] })
    expect(await onHand(batch.id)).toBe(96)
    const draft = await invoiceOf(line.visit.id)
    expect(draft).toMatchObject({
      status: 'draft',
      visitId: line.visit.id,
      patientId: line.visit.patientId,
      clientId: line.visit.clientId,
      totalMinor: 200,
      lines: [
        {
          kind: 'dispense',
          serviceId: null,
          description: { az: 'Amoksisillin 250 mg', ru: 'Амоксициллин 250 mg', en: 'Amoxicillin 250 mg' },
          quantity: 4,
          unit: 'tablet',
          batches: [{ number: batch.number, expiryOn: batch.expiryOn }],
          actId: expect.any(String),
          unitPriceMinor: 50,
          totalMinor: 200,
        },
      ],
    })

    const second = await answered<Prescription>(await dispense(line, batch.id, 10, { login: logins.assistant }))
    expect(second.lines[0]?.dispensed).toBe(14)
    expect(await onHand(batch.id)).toBe(86)
    const added = await invoiceOf(line.visit.id)
    expect(added?.id).toBe(draft?.id)
    expect(added?.version).toBeGreaterThan(draft?.version as number)
    expect(added?.lines.map((item) => item.quantity)).toEqual([4, 10])

    const over = await dispense(line, batch.id, 1)
    expect(over.status).toBe(409)
    expect(await over.json()).toMatchObject({ code: 'vetora.more_than_prescribed' })
    expect(await onHand(batch.id)).toBe(86)
  })

  it('RX-3, ADR 0012: a corrected invoice hands its medicine on to the draft in its place, which charges it alone; the next dispense joins that draft (#63)', async () => {
    const line = await prescribed()
    const batch = await received()
    await answered(await dispense(line, batch.id, 4))
    const draft = (await invoiceOf(line.visit.id)) as Invoice
    const issued = await answered<Invoice>(await change(`/invoices/${draft.id}/issue`, draft.version))
    expect((await dispense(line, batch.id, 1)).status).toBe(409)

    const corrected = await answered<Invoice>(
      await change(`/invoices/${issued.id}/correct`, issued.version, {
        body: { id: uuidv7(), reason: 'Wrong amount' },
      }),
    )
    expect(corrected.lines).toMatchObject([{ kind: 'dispense', quantity: 4, actId: issued.lines[0]?.actId }])
    const kept = await change(`/invoices/${corrected.id}/lines/${corrected.lines[0]?.id}/remove`, corrected.version)
    expect(kept.status).toBe(409)
    expect(await kept.json()).toMatchObject({ code: 'vetora.incomplete_dispense' })
    await answered(await dispense(line, batch.id, 1))
    expect((await invoiceOf(line.visit.id))?.lines.map((item) => item.quantity)).toEqual([4, 1])
    const { rows } = await migrator.query(
      `select v.status, count(*)::int as lines from ${schema()}.dispense_event d
       join ${schema()}.invoice_line i on i.dispense_event_id = d.id join ${schema()}.invoice v on v.id = i.invoice_id
       where d.prescription_line_id = $1 group by v.status order by v.status`,
      [line.lineId],
    )
    expect(rows).toEqual([
      { status: 'draft', lines: 2 },
      { status: 'void', lines: 1 },
    ])
    expect(await onHand(batch.id)).toBe(95)
  })

  it('a dispense joins the services on the draft, whose lines stay editable while its own is fixed', async () => {
    const line = await prescribed()
    const batch = await received()
    const id = uuidv7()
    const { id: visitId, ...of } = line.visit
    const serviceLine = uuidv7()
    let invoice = await answered<Invoice>(
      await practice.request(desk, `/invoices/${id}`, {
        method: 'PUT',
        body: { visitId, ...of, line: { id: serviceLine, serviceId, quantity: 1 } },
      }),
    )
    expect(invoice.lines[0]).toMatchObject({ kind: 'service', unit: null, batches: [], actId: null })
    await answered(await dispense(line, batch.id, 2))
    // The version the invoice had before the dispense is stale.
    const quantity = { method: 'PUT', body: { quantity: 3 } } as const
    expect((await change(`/invoices/${id}/lines/${serviceLine}/quantity`, invoice.version, quantity)).status).toBe(412)
    invoice = (await invoiceOf(visitId)) as Invoice
    expect(invoice.id).toBe(id)
    invoice = await answered(await change(`/invoices/${id}/lines/${serviceLine}/quantity`, invoice.version, quantity))
    const medicine = invoice.lines.find((item) => item.kind === 'dispense')?.id
    for (const response of [
      await change(`/invoices/${id}/lines/${medicine}/quantity`, invoice.version, quantity),
      await change(`/invoices/${id}/lines/${medicine}/remove`, invoice.version),
    ]) {
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ code: 'vetora.incomplete_dispense' })
    }
    expect(await invoiceOf(visitId)).toEqual(invoice)
  })

  it('a dispense takes its share of the discount on the whole invoice, and one of its own once that is gone (#60)', async () => {
    const line = await prescribed()
    const batch = await received()
    await answered(await dispense(line, batch.id, 4))
    let invoice = (await invoiceOf(line.visit.id)) as Invoice
    const reason = 'Regular client'
    const give = async (path: string, discount: unknown) =>
      answered<Invoice>(
        await change(`/invoices/${invoice.id}${path}/discount`, invoice.version, { method: 'PUT', body: { discount } }),
      )
    invoice = await give('', { type: 'percent', percent: 10, reason })
    expect(invoice).toMatchObject({ subtotalMinor: 200, totalMinor: 180 })
    await answered(await dispense(line, batch.id, 10))
    invoice = (await invoiceOf(line.visit.id)) as Invoice
    expect(invoice).toMatchObject({ subtotalMinor: 700, discount: { percent: 10, amountMinor: 70 }, totalMinor: 630 })

    invoice = await give('', null)
    expect(invoice).toMatchObject({ discount: null, totalMinor: 700 })
    invoice = await give(`/lines/${invoice.lines[0]?.id}`, { type: 'percent', percent: 100, reason })
    expect(invoice.lines[0]).toMatchObject({ quantity: 4, discount: { percent: 100, amountMinor: 200 }, totalMinor: 0 })
  })

  it('once the invoice is issued a dispense is refused, and neither stock nor the prescription changes', async () => {
    const line = await prescribed()
    const batch = await received()
    await answered(await dispense(line, batch.id, 4))
    const draft = (await invoiceOf(line.visit.id)) as Invoice
    const invoice = await answered<Invoice>(await change(`/invoices/${draft.id}/issue`, draft.version))
    const refused = await dispense(line, batch.id, 2)
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ code: 'vetora.frozen_record' })
    expect(await onHand(batch.id)).toBe(96)
    expect(await written(line.lineId)).toEqual({ events: 1, movements: 1, lines: 1 })
    expect(await invoiceOf(line.visit.id)).toEqual(invoice)
  })

  it('a draft discarded while a dispense waits for it is replaced by a new one', async () => {
    const line = await prescribed()
    const batch = await received()
    const { id: visitId, ...of } = line.visit
    const id = uuidv7()
    await answered(
      await practice.request(desk, `/invoices/${id}`, {
        method: 'PUT',
        body: { visitId, ...of, line: { id: uuidv7(), serviceId, quantity: 1 } },
      }),
    )
    await migrator.query('begin')
    await migrator.query(`update ${schema()}.invoice set status = 'discarded' where id = $1`, [id])
    const waiting = dispense(line, batch.id, 4)
    try {
      await expect
        .poll(async () => (await migrator.query('select 1 from pg_locks where not granted')).rowCount)
        .toBeGreaterThan(0)
    } finally {
      await migrator.query('commit')
    }
    expect((await waiting).status).toBe(200)
    const draft = await invoiceOf(visitId)
    expect(draft?.id).not.toBe(id)
    expect(draft?.lines).toHaveLength(1)
  })

  it('the same dispense again changes nothing, one after the other or both at once; its id for another quantity or line is taken', async () => {
    const line = await prescribed()
    const batch = await received()
    const dispenseId = uuidv7()
    const answers = await Promise.all([
      dispense(line, batch.id, 4, { dispenseId }),
      dispense(line, batch.id, 4, { dispenseId }),
    ])
    for (const response of [...answers, await dispense(line, batch.id, 4, { dispenseId })]) {
      expect((await answered<Prescription>(response)).lines[0]?.dispensed).toBe(4)
    }
    expect(await written(line.lineId)).toEqual({ events: 1, movements: 1, lines: 1 })
    expect(await onHand(batch.id)).toBe(96)
    expect((await dispense(line, batch.id, 5, { dispenseId })).status).toBe(409)
    const other = await prescribed()
    expect((await dispense(other, batch.id, 4, { dispenseId })).status).toBe(409)
    expect(await written(other.lineId)).toEqual({ events: 0, movements: 0, lines: 0 })
    expect(await onHand(batch.id)).toBe(96)
  })

  it('a dispense already made is answered as made once its invoice is issued', async () => {
    const line = await prescribed()
    const batch = await received()
    const dispenseId = uuidv7()
    await answered(await dispense(line, batch.id, 4, { dispenseId }))
    const draft = (await invoiceOf(line.visit.id)) as Invoice
    await answered(await change(`/invoices/${draft.id}/issue`, draft.version))
    expect((await answered<Prescription>(await dispense(line, batch.id, 4, { dispenseId }))).lines[0]?.dispensed).toBe(
      4,
    )
  })

  it('a later price touches no line already charged, and is what the next one is charged', async () => {
    const line = await prescribed()
    const batch = await received()
    await answered(await dispense(line, batch.id, 4))
    try {
      expect(await load(75)).toMatchObject({ updated: 1 })
      await answered(await dispense(line, batch.id, 2))
      expect((await invoiceOf(line.visit.id))?.lines.map((item) => [item.unitPriceMinor, item.totalMinor])).toEqual([
        [50, 200],
        [75, 150],
      ])
    } finally {
      await load(50)
    }
  })

  it('RX-2: a draft, a cancelled prescription and a line to buy at a pharmacy are refused, naming the rule', async () => {
    const batch = await received()
    const draft = await prescribed({ issue: false })
    await refusedBy(await dispense(draft, batch.id, 1), 'vetora.not_dispensable', draft.lineId)
    const toBuy = await prescribed({ suppliedByClinic: false })
    await refusedBy(await dispense(toBuy, batch.id, 1), 'vetora.not_dispensable', toBuy.lineId)
    const cancelled = await prescribed()
    await answered(
      await change(`/prescriptions/${cancelled.id}/cancel`, cancelled.prescription.version, {
        body: { reason: 'Wrong medicine' },
      }),
    )
    await refusedBy(await dispense(cancelled, batch.id, 1), 'vetora.not_dispensable', cancelled.lineId)
    // A refusal leaves no draft invoice behind either.
    expect(await invoiceOf(cancelled.visit.id)).toBeNull()
  })

  it('RX-1: an expired lot, one put aside, another product’s and more than the lot holds are refused, naming the rule', async () => {
    const line = await prescribed()
    const aside = await received()
    await migrator.query(`update ${schema()}.lot set status = 'quarantined' where id = $1`, [aside.id])
    for (const lot of [await received({ expiresIn: -1 }), aside, await received({ product: 'Meloxicam' })]) {
      await refusedBy(await dispense(line, lot.id, 1), 'vetora.lot_not_usable', line.lineId)
    }
    const few = await received({ quantity: 3 })
    await refusedBy(await dispense(line, few.id, 4), 'vetora.stock_below_zero', line.lineId)
  })

  it('a prescription dispensed from cannot be cancelled', async () => {
    const line = await prescribed()
    await answered(await dispense(line, (await received()).id, 1))
    const refused = await change(`/prescriptions/${line.id}/cancel`, line.prescription.version, {
      body: { reason: 'Wrong medicine' },
    })
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ code: 'vetora.prescription_dispensed' })
  })

  it('the lots offered: this product’s with stock, earliest expiry first; no empty, expired or quarantined one, the store named only when there are several', async () => {
    const offered = async (location = practice.locationId, login = desk) =>
      (await answered<UsableLots>(await practice.request(login, `/products/${products.meloxicam}/lots`, { location })))
        .lots
    const meloxicam = (options = {}) => received({ product: 'Meloxicam', ...options })
    const [later, sooner, today] = [
      await meloxicam({ expiresIn: 60, quantity: 7.5 }),
      await meloxicam({ expiresIn: 20 }),
      await meloxicam({ expiresIn: 0 }),
    ]
    await meloxicam({ expiresIn: -1 })
    const empty = await meloxicam()
    await migrator.query(
      `insert into ${schema()}.stock_movement (location_id, lot_id, quantity_delta, kind) values ($1, $2, -100, 'adjustment')`,
      [practice.locationId, empty.id],
    )
    const aside = await meloxicam()
    await migrator.query(`update ${schema()}.lot set status = 'quarantined' where id = $1`, [aside.id])
    const row = (lot: typeof later, quantity: number, stockLocation: string | null) => ({
      ...lot,
      onHand: quantity,
      stockLocation,
    })
    // A lot received earlier in this file for another case may be among them: only these are read.
    const ours = new Set([later.id, sooner.id, today.id, empty.id, aside.id])
    const seen = async () => (await offered()).filter((lot) => ours.has(lot.id))
    expect(await seen()).toEqual([row(today, 100, null), row(sooner, 100, null), row(later, 7.5, null)])
    expect((await offered()).every((lot) => lot.expiryOn >= dateInBaku(0))).toBe(true)

    const added = await migrator.query<{ id: string }>(
      `insert into ${schema()}.stock_location (location_id, name, kind) values ($1, 'Fridge', 'fridge') returning id`,
      [practice.locationId],
    )
    try {
      const store = (await seen()).map((lot) => lot.stockLocation)
      expect(new Set(store).size).toBe(1)
      expect(store[0]).toEqual(expect.any(String))
    } finally {
      await migrator.query(`delete from ${schema()}.stock_location where id = $1`, [added.rows[0]?.id])
    }
    const branch = await migrator.query<{ id: string }>(
      `insert into ${schema()}.location (name) values ('Gənclik') returning id`,
    )
    const branchId = branch.rows[0]?.id as string
    try {
      expect(await offered(branchId)).toEqual([])
      // And what is not offered there cannot be dispensed there (IN-5).
      const line = await prescribed()
      const here = await received()
      await refusedBy(await dispense(line, here.id, 1, { location: branchId }), 'vetora.lot_not_usable', line.lineId)
    } finally {
      await migrator.query(`update ${schema()}.location set active = false where id = $1`, [branchId])
    }
  })

  it('the matrix: a vet, an assistant and a receptionist dispense; a manager alone and a groomer are refused; a manager reads the lots, a groomer does not', async () => {
    const line = await prescribed()
    const batch = await received()
    for (const login of [vet, logins.assistant, desk]) {
      expect((await dispense(line, batch.id, 1, { login })).status, login.handle).toBe(200)
    }
    for (const login of [practice.manager, logins.groomer]) {
      expect((await dispense(line, batch.id, 1, { login })).status, login.handle).toBe(403)
    }
    expect(await written(line.lineId)).toEqual({ events: 3, movements: 3, lines: 3 })
    const lots = `/products/${products.amoxicillin}/lots`
    expect((await practice.request(practice.manager, lots)).status).toBe(200)
    expect((await practice.request(logins.groomer, lots)).status).toBe(403)
  })

  it('RX-4: a controlled medicine is handed over by an assistant or a vet, who sign the register; a receptionist is refused and nothing is written (#55)', async () => {
    const line = await prescribed({ productId: products.ketamine })
    expect(line.prescription.lines[0]).toMatchObject({ isControlled: true })
    const batch = await received({ product: 'Ketamine' })
    expect((await dispense(line, batch.id, 1)).status).toBe(403)
    expect(await written(line.lineId)).toEqual({ events: 0, movements: 0, lines: 0 })
    await answered(await dispense(line, batch.id, 1, { login: logins.assistant }))
    const { rows } = await migrator.query(
      `select entry_no::int as no, balance_after::float8 as balance, encounter_id as visit, signed_by as signed
       from ${schema()}.controlled_drug_entry where product_id = $1 order by entry_no`,
      [products.ketamine],
    )
    expect(rows).toEqual([
      { no: 1, balance: 100, visit: null, signed: practice.manager.userId },
      { no: 2, balance: 99, visit: line.visit.id, signed: logins.assistant.userId },
    ])
  })

  it('another practice’s lot and prescription are not there; nor is a line of another prescription', async () => {
    const line = await prescribed()
    const batch = await received()
    const other = await provisionApiPractice(urls, { name: 'Beta Vet' })
    try {
      const theirDesk = await other.addStaff('desk', ['receptionist'])
      const from = (id: string, lineId: string) =>
        other.request(theirDesk, `/prescriptions/${id}/lines/${lineId}/dispenses/${uuidv7()}`, {
          method: 'PUT',
          body: { lotId: batch.id, quantity: 1 },
        })
      expect((await from(line.id, line.lineId)).status).toBe(404)
      const lots = await other.request(theirDesk, `/products/${products.amoxicillin}/lots`)
      expect(await answered<UsableLots>(lots)).toEqual({ lots: [] })
      // Nor is a lot of theirs one this practice can use.
      await load(50, other.slug)
      const theirs = await received({ by: other })
      await refusedBy(await dispense(line, theirs.id, 1), 'vetora.lot_not_usable', line.lineId)
    } finally {
      await other.drop()
    }
    const stranger = await prescribed()
    expect((await dispense({ id: stranger.id, lineId: line.lineId }, batch.id, 1)).status).toBe(404)
    expect((await dispense({ id: uuidv7(), lineId: line.lineId }, batch.id, 1)).status).toBe(404)
  })

  it('a quantity of nothing, or finer than a thousandth, is no request', async () => {
    const line = await prescribed()
    const batch = await received()
    for (const quantity of [0, -1, 0.0005]) {
      expect((await dispense(line, batch.id, quantity)).status, String(quantity)).toBe(400)
    }
  })
})
