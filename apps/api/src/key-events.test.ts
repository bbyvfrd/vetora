import type { Invoice, Prescription, VisitInvoice } from '@vetora/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadProducts, loadServices } from './modules/inventory/index.js'
import { migrate } from './platform/db/migrator.js'
import {
  connectTestClient,
  databaseTestsEnabled,
  escapeIdentifier as ident,
  resetTestDatabase,
  type TestClient,
  testDatabaseUrls,
} from './platform/db/test-support.js'
import { uuidv7 } from './platform/ids.js'
import {
  type ApiPractice,
  type Login,
  provisionApiPractice,
  receiveLot,
  runCommand,
  startVisit,
} from './test-support.js'

/**
 * `key-events` (#121) at seam 2: a clinic works through the API, its records are moved to the days the cases are about,
 * and the command counts them as vetora_backup.
 */
describe.skipIf(!databaseTestsEnabled())('key-events (#121, seam 2)', () => {
  const urls = databaseTestsEnabled() ? testDatabaseUrls() : { migrator: '', app: '', backup: '' }
  let migrator: TestClient
  let practice: ApiPractice
  let quiet: ApiPractice
  let vet: Login
  let dog: string
  let serviceId: string
  let productId: string
  let lotId: string

  const answered = async <T>(response: Response | Promise<Response>): Promise<T> => {
    const answer = await response
    expect(answer.status).toBe(200)
    return (await answer.json()) as T
  }
  const change = <T>(path: string, version: number, body?: object) =>
    answered<T>(
      practice.request(vet, path, { method: 'POST', headers: { 'if-match': `"${version}"` }, ...(body && { body }) }),
    )
  const pay = (clientId: string, amountMinor: number, owedMinor: number) =>
    answered(
      practice.request(vet, `/clients/${clientId}/payments/${uuidv7()}`, {
        method: 'PUT',
        body: { amountMinor, owedMinor, method: 'cash', receivedMinor: null, fiscalReceiptNumber: null },
      }),
    )

  /** Move a record to another moment, which only a test may: its history is frozen for everyone else. */
  async function moved(table: string, where: string, id: string, columns: Record<string, string>) {
    const name = `${ident(practice.schema)}.${ident(table)}`
    const set = Object.entries(columns).map(([column, at]) => `${ident(column)} = '${at}'`)
    await migrator.query(`alter table ${name} disable trigger user`)
    await migrator.query(`update ${name} set ${set.join(', ')} where ${where} = $1`, [id])
    await migrator.query(`alter table ${name} enable trigger user`)
  }

  async function counted(args: string[]) {
    const run = await runCommand('key-events', args, { DATABASE_URL_BACKUP: urls.backup })
    const [heading, ...lines] = run.stdout
      .split('\n')
      .filter((line) => line && !line.startsWith('{'))
      .map((line) => line.split('\t'))
    return { ...run, heading, lines }
  }

  /** A visit with an invoice of one consultation at 25,00 ₼, issued unless told otherwise. */
  async function visitWithInvoice({ issued = true } = {}) {
    const visit = await startVisit(practice, vet, dog)
    const { clientId, patientId } = visit
    const line = { id: uuidv7(), serviceId, quantity: 1 }
    const body = { visitId: visit.id, patientId, clientId, line }
    let invoice = await answered<Invoice>(practice.request(vet, `/invoices/${uuidv7()}`, { method: 'PUT', body }))
    if (issued) invoice = await change<Invoice>(`/invoices/${invoice.id}/issue`, invoice.version)
    return { visit, invoice }
  }

  beforeAll(async () => {
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'key-events.test')
    await migrator.query("select set_config('app.migration', 'key-events.test', false)")
    practice = await provisionApiPractice(urls, { timeZone: 'Asia/Baku' })
    quiet = await provisionApiPractice(urls)
    vet = await practice.addStaff('vet', ['veterinarian', 'receptionist'])
    const to = { migratorUrl: urls.migrator, practiceCode: practice.slug }
    await loadProducts({
      ...to,
      products: [
        {
          names: { en: 'Amoxicillin' },
          kind: 'drug',
          stockUnit: 'tablet',
          isControlled: false,
          requiresPrescription: true,
          priceMinor: 50,
          currency: 'AZN',
          doses: [],
        },
      ],
    })
    await loadServices({
      ...to,
      services: [{ names: { en: 'Consultation' }, category: 'consultation', priceMinor: 2500, currency: 'AZN' }],
    })
    lotId = (await receiveLot(urls, practice, { product: 'Amoxicillin' })).id
    const read = <T>(path: string) => answered<T>(practice.request(vet, path))
    productId = (await read<{ products: { id: string }[] }>('/products')).products[0]?.id as string
    serviceId = (await read<{ services: { id: string }[] }>('/services')).services[0]?.id as string
    const { species } = await read<{ species: { id: string; code: string }[] }>('/species')
    dog = species.find(({ code }) => code === 'dog')?.id as string
  }, 60_000)

  afterAll(async () => {
    await migrator?.end()
    await resetTestDatabase(urls)
  })

  it('counts by clinic and week, in the clinic’s own days: Monday begins four hours before it does in UTC', async () => {
    const { visit } = await visitWithInvoice({ issued: false })
    const prescriptionId = uuidv7()
    const lineId = uuidv7()
    const line = {
      id: lineId,
      productId,
      dose: 1,
      route: 'oral',
      frequency: 'twice_a_day',
      days: 7,
      quantity: 14,
      note: '',
      suppliedByClinic: true,
    }
    const written = await answered<Prescription>(
      practice.request(vet, `/prescriptions/${prescriptionId}`, { method: 'PUT', body: { visitId: visit.id, line } }),
    )
    await change(`/prescriptions/${prescriptionId}/issue`, written.version)
    const dispenses = [uuidv7(), uuidv7()] as const
    for (const id of dispenses) {
      const path = `/prescriptions/${prescriptionId}/lines/${lineId}/dispenses/${id}`
      await answered(practice.request(vet, path, { method: 'PUT', body: { lotId, quantity: 7 } }))
    }
    const { invoice } = await answered<VisitInvoice>(practice.request(vet, `/visits/${visit.id}/invoice`))
    if (!invoice) throw new Error('the visit has no invoice')
    await change(`/invoices/${invoice.id}/issue`, invoice.version)
    // 25,00 ₼ and fourteen tablets at 0,50 ₼, paid in two parts.
    await pay(visit.clientId, 1000, 3200)
    await pay(visit.clientId, 2200, 2200)
    const note = {
      reasonForVisit: 'Limps',
      anamnesis: '',
      examination: '',
      diagnosis: '',
      treatment: '',
      recommendations: '',
    }
    const headers = { 'if-match': '"1"' }
    await answered(practice.request(vet, `/visits/${visit.id}/note`, { method: 'PUT', headers, body: note }))
    await change(`/visits/${visit.id}/complete`, 2)

    // Sunday evening in Baku, and Monday there while it is Sunday still in UTC.
    const sunday = '2026-11-08T19:59:00Z'
    const monday = '2026-11-08T20:00:00Z'
    await moved('encounter', 'id', visit.id, { started_at: '2026-11-05T08:00:00Z', finalised_at: monday })
    await moved('dispense_event', 'id', dispenses[0], { occurred_at: sunday })
    await moved('dispense_event', 'id', dispenses[1], { occurred_at: monday })
    await moved('invoice', 'id', invoice.id, { issued_at: '2026-11-05T08:00:00Z' })
    await moved('payment_allocation', 'invoice_id', invoice.id, { created_at: '2026-11-06T08:00:00Z' })
    const last = await migrator.query<{ id: string }>(
      `select id from ${ident(practice.schema)}.payment_allocation where invoice_id = $1 order by id desc limit 1`,
      [invoice.id],
    )
    await moved('payment_allocation', 'id', last.rows[0]?.id as string, { created_at: '2026-11-17T08:00:00Z' })

    const run = await counted(['--from', '2026-11-04', '--to', '2026-11-22', '--practice', practice.slug])
    expect(run.code).toBe(0)
    expect(run.heading).toEqual(['practice', 'week_from', 'visits_completed', 'medicines_dispensed', 'invoices_paid'])
    expect(run.lines).toEqual([
      [practice.slug, '2026-11-02', '0', '1', '0'],
      [practice.slug, '2026-11-09', '1', '1', '0'],
      [practice.slug, '2026-11-16', '0', '0', '1'],
    ])
    // Only the days asked for, though the weeks are named by their Mondays.
    expect((await counted(['--from', '2026-11-10', '--to', '2026-11-15', '--practice', practice.slug])).lines).toEqual([
      [practice.slug, '2026-11-09', '0', '0', '0'],
    ])
  })

  it('leaves out a visit cancelled or still open, and an invoice that is a draft, paid in part or corrected', async () => {
    const cancelled = await startVisit(practice, vet, dog)
    await change(`/visits/${cancelled.id}/cancel`, 1)
    await visitWithInvoice({ issued: false })
    const part = await visitWithInvoice()
    await pay(part.visit.clientId, 1000, 2500)
    const corrected = await visitWithInvoice()
    await pay(corrected.visit.clientId, 2500, 2500)
    const paid = await answered<Invoice>(practice.request(vet, `/invoices/${corrected.invoice.id}`))
    await answered(
      practice.request(practice.manager, `/invoices/${paid.id}/correct`, {
        method: 'POST',
        headers: { 'if-match': `"${paid.version}"` },
        body: { id: uuidv7(), reason: 'Wrong service' },
      }),
    )

    const { lines } = await counted([])
    expect(lines).toHaveLength(8)
    expect(lines.map((line) => line.slice(2).join())).toEqual(Array.from({ length: 8 }, () => '0,0,0'))
    expect(new Set(lines.map(([slug]) => slug))).toEqual(new Set([practice.slug, quiet.slug]))

    const whole = await visitWithInvoice()
    await pay(whole.visit.clientId, 2500, 2500)
    const { lines: since } = await counted(['--practice', practice.slug])
    expect(since.at(-1)?.slice(2)).toEqual(['0', '0', '1'])
  })

  it('refuses a clinic it does not know, a day that is none and a period that ends before it begins', async () => {
    const runs = await Promise.all(
      [
        ['--practice', 'nobody'],
        ['--from', 'yesterday'],
        ['--from', '2026-11-09', '--to', '2026-11-08'],
        ['--weeks', '3'],
      ].map(counted),
    )
    expect(runs.map((run) => run.code)).toEqual([1, 1, 1, 1])
    expect(runs[0]?.lines).toEqual([])
    expect(runs[0]?.stdout).toContain('no practice has that code')
  })
})
