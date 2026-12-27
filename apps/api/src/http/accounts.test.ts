import type { AccountEntry, ClientAccount, ClientsFound, Invoice } from '@vetora/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadServices } from '../modules/inventory/index.js'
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
 * A client's money without a visit through the API (#62; spec #59, stories 8 to 11, 18), seam 2: clients found by name
 * and phone and by what they owe, the account with the balance after each entry, a payment that settles the oldest
 * invoices, and a payment's fiscal receipt, recorded with it or later and corrected by a new one (BL-4). How a payment
 * is split and what the database refuses of it are invoices.test.ts and src/platform/db/billing.test.ts.
 */
describe.skipIf(!databaseTestsEnabled())("a client's account (#62, seam 2)", () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  let vet: Login
  let desk: Login
  let groomer: Login
  let dog: string
  let consultation: string

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'accounts.test')
    await migrator.query("select set_config('app.migration', 'accounts.test', false)")
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    vet = await practice.addStaff('leyla', ['veterinarian'], { name: 'Leyla Həsənova' })
    desk = await practice.addStaff('aysel', ['receptionist'], { name: 'Aysel Quliyeva' })
    groomer = await practice.addStaff('nigar', ['groomer'], { name: 'Nigar Əliyeva' })
    await loadServices({
      migratorUrl: urls.migrator,
      practiceCode: practice.slug,
      services: [
        {
          names: { az: 'Müayinə', ru: 'Осмотр', en: 'Consultation' },
          category: 'consultation',
          priceMinor: 2500,
          currency: 'AZN',
        },
      ],
    })
    const list = (await (await practice.request(desk, '/services')).json()) as { services: { id: string }[] }
    consultation = list.services[0]?.id as string
    const species = (await (await practice.request(desk, '/species')).json()) as {
      species: { id: string; code: string }[]
    }
    dog = species.species.find((item) => item.code === 'dog')?.id as string
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  const schema = () => ident(practice.schema)

  /** A client registered with a dog. */
  async function registered(lastName: string, firstName: string, phone: string) {
    const client = { type: 'new', id: uuidv7(), firstName, lastName, phone, preferredLanguage: 'az' }
    const patient = { type: 'new', id: uuidv7(), name: 'Şəkər', speciesId: dog, sex: 'female' }
    const response = await practice.request(desk, '/registrations', { method: 'PUT', body: { client, patient } })
    expect(response.status).toBe(200)
    return { clientId: client.id, patientId: patient.id }
  }
  type Registered = Awaited<ReturnType<typeof registered>>

  /** A visit of theirs with an issued invoice of `quantity` consultations at 25,00 ₼. */
  async function charged({ clientId, patientId }: Registered, quantity = 1): Promise<Invoice> {
    const visitId = uuidv7()
    const ids = { client: { type: 'existing', id: clientId }, patient: { type: 'existing', id: patientId } }
    expect((await practice.request(vet, `/visits/${visitId}`, { method: 'PUT', body: ids })).status).toBe(200)
    const draft = (await (
      await practice.request(desk, `/invoices/${uuidv7()}`, {
        method: 'PUT',
        body: { visitId, patientId, clientId, line: { id: uuidv7(), serviceId: consultation, quantity } },
      })
    ).json()) as Invoice
    const issued = await practice.request(desk, `/invoices/${draft.id}/issue`, {
      method: 'POST',
      headers: { 'if-match': `"${draft.version}"` },
    })
    expect(issued.status).toBe(200)
    return (await issued.json()) as Invoice
  }

  const pay = (clientId: string, body: Record<string, unknown>, paymentId = uuidv7(), login = desk) =>
    practice.request(login, `/clients/${clientId}/payments/${paymentId}`, {
      method: 'PUT',
      body: { method: 'cash', receivedMinor: null, fiscalReceiptNumber: null, ...body },
    })
  const accountOf = async (clientId: string) => {
    const response = await practice.request(desk, `/clients/${clientId}/account`)
    expect(response.status).toBe(200)
    return (await response.json()) as ClientAccount
  }
  const search = async (text: string) => {
    const response = await practice.request(desk, '/clients/search', { method: 'POST', body: { text } })
    expect(response.status).toBe(200)
    return (await response.json()) as ClientsFound
  }
  const record = (paymentId: string, number: string, replacesId: string | null, receiptId = uuidv7(), login = desk) =>
    practice.request(login, `/payments/${paymentId}/fiscal-receipts/${receiptId}`, {
      method: 'PUT',
      body: { number, replacesId },
    })

  it('finds clients by part of a name, in Azerbaijani letters or plain ones, and by a phone in any form; with nothing typed, who owes, the most first', async () => {
    const ismayil = await registered('İsmayılova', 'Çinarə', '+994 55 777 11 22')
    const memmed = await registered('Məmmədov', 'Əli', '050 777 33 44')
    const quiet = await registered('Məmmədzadə', 'Günel', '070 555 66 77')
    await charged(ismayil)
    await charged(memmed, 2)

    const named = async (text: string) => (await search(text)).clients.map(({ lastName }) => lastName)
    expect(await named('ismayil')).toEqual(['İsmayılova'])
    expect(await named('ÇINARƏ İSMAYIL')).toEqual(['İsmayılova'])
    expect(await named('memmed')).toEqual(['Məmmədov', 'Məmmədzadə'])
    expect(await named('memmed gunel')).toEqual(['Məmmədzadə'])
    for (const phone of [
      '0557771122',
      '(055) 777-11',
      '+994 55 777',
      '+994 (0)55 777 11 22',
      '+994 (0)55 777',
      '7711',
    ]) {
      expect(await named(phone), phone).toEqual(['İsmayılova'])
    }
    expect(await named('%')).toEqual([])
    expect(await named('Petrov')).toEqual([])

    const owing = await search('  ')
    expect(owing).toMatchObject({ more: false })
    expect(owing.clients.map(({ id, phone, balance }) => [id, phone, balance])).toEqual([
      [memmed.clientId, '050 777 33 44', { amountMinor: 5000, currency: 'AZN' }],
      [ismayil.clientId, '+994 55 777 11 22', { amountMinor: 2500, currency: 'AZN' }],
    ])
    expect((await search('gunel')).clients).toMatchObject([{ id: quiet.clientId, balance: null }])
  })

  it('BL-6: the account carries the balance after each entry, the last one the view’s; a payment with no visit settles the oldest invoices, and a retry changes nothing', async () => {
    const client = await registered('Quliyev', 'Tural', '051 222 33 44')
    const first = await charged(client)
    const second = await charged(client, 2)
    const { clientId } = client
    expect(await accountOf(clientId)).toMatchObject({
      client: { lastName: 'Quliyev', phone: '051 222 33 44' },
      balanceMinor: 7500,
      debt: {
        unpaid: [
          { invoiceId: first.id, visitId: first.visitId, remainderMinor: 2500 },
          { invoiceId: second.id, remainderMinor: 5000 },
        ],
      },
    })

    const paymentId = uuidv7()
    const body = { amountMinor: 4000, owedMinor: 7500, fiscalReceiptNumber: ' 000123 ' }
    const response = await pay(clientId, body, paymentId)
    expect(response.status).toBe(200)
    const account = (await response.json()) as ClientAccount
    expect(account.debt).toMatchObject({
      unpaid: [{ invoiceId: second.id, remainderMinor: 3500 }],
      prepaymentMinor: 0,
    })
    expect(account.entries).toMatchObject([
      {
        kind: 'charge',
        amountMinor: 2500,
        balanceAfterMinor: 2500,
        invoice: { number: first.number, visitId: first.visitId },
        payment: null,
      },
      { kind: 'charge', amountMinor: 5000, balanceAfterMinor: 7500 },
      {
        kind: 'payment',
        amountMinor: -4000,
        balanceAfterMinor: 3500,
        invoice: null,
        payment: {
          id: paymentId,
          method: 'cash',
          receivedBy: { displayName: 'Aysel Quliyeva' },
          fiscalReceipt: { number: '000123' },
        },
      },
    ])
    const { rows } = await migrator.query(`select balance_minor from ${schema()}.client_balance where client_id = $1`, [
      clientId,
    ])
    expect(rows).toEqual([{ balance_minor: '3500' }])
    expect(account.balanceMinor).toBe(3500)

    expect(await (await pay(clientId, body, paymentId)).json()).toEqual(account)
    const refusals = [
      [await pay(clientId, { ...body, amountMinor: 100 }, paymentId), 'payment_taken'],
      [await pay(clientId, { amountMinor: 3500, owedMinor: 7500 }), 'debt_changed'],
    ] as const
    for (const [refused, code] of refusals) {
      expect(refused.status).toBe(409)
      expect(await refused.json()).toMatchObject({ errors: [{ code }] })
    }
    expect(await accountOf(clientId)).toEqual(account)

    const ahead = await pay(clientId, { amountMinor: 5000, owedMinor: 3500, method: 'transfer' })
    expect(await ahead.json()).toMatchObject({ balanceMinor: -1500, debt: { unpaid: [], prepaymentMinor: 1500 } })
  })

  it('two payments of one client’s whole debt at once: one is taken, the other told that the debt changed', async () => {
    const client = await registered('Hacıyev', 'Rəşad', '051 888 99 00')
    await charged(client)
    const both = await Promise.all([1, 2].map(() => pay(client.clientId, { amountMinor: 2500, owedMinor: 2500 })))
    expect(both.map((response) => response.status).sort()).toEqual([200, 409])
    expect(await accountOf(client.clientId)).toMatchObject({ balanceMinor: 0, debt: { prepaymentMinor: 0 } })
  })

  it('BL-4: a fiscal receipt is recorded later and corrected by a new one, the old one kept; the number read must be the one that stands', async () => {
    const { clientId } = await registered('Vəliyev', 'Kamran', '051 444 55 66')
    const paymentId = uuidv7()
    expect((await pay(clientId, { amountMinor: 1000, owedMinor: 0, method: 'card' }, paymentId)).status).toBe(200)
    const receipt = async () =>
      ((await accountOf(clientId)).entries.at(-1) as AccountEntry).payment?.fiscalReceipt ?? null
    expect(await receipt()).toBeNull()

    const first = uuidv7()
    expect((await record(paymentId, '77', null, first)).status).toBe(200)
    // A retry changes nothing; the same id for another number is another receipt's.
    expect(await (await record(paymentId, '77', null, first)).json()).toEqual({ id: first, number: '77' })
    expect((await record(paymentId, '78', null, first)).status).toBe(409)
    const second = uuidv7()
    const corrections = await Promise.all([record(paymentId, '78', first, second), record(paymentId, '79', first)])
    expect(corrections.map(({ status }) => status).sort()).toEqual([200, 409])
    const stale = await record(paymentId, '80', null)
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ errors: [{ path: ['replacesId'], code: 'receipt_changed' }] })
    expect((await receipt())?.number).toBe(corrections[0]?.status === 200 ? '78' : '79')
    const { rows } = await migrator.query(
      `select number, amount_minor, replaces_fiscal_receipt_id from ${schema()}.fiscal_receipt where payment_id = $1
       order by issued_at, id`,
      [paymentId],
    )
    expect(rows).toMatchObject([
      { number: '77', amount_minor: '1000', replaces_fiscal_receipt_id: null },
      { replaces_fiscal_receipt_id: first },
    ])
    expect((await record(uuidv7(), '1', null)).status).toBe(404)
    expect((await record(paymentId, ' ', null)).status).toBe(400)
  })

  const refund = (
    paymentId: string,
    amountMinor: number,
    { refundId = uuidv7(), login = desk, method = 'cash', reason = 'Typed wrong' } = {},
  ) =>
    practice.request(login, `/payments/${paymentId}/refunds/${refundId}`, {
      method: 'PUT',
      body: { amountMinor, method, reason },
    })
  it('BL-5: a payment settles the invoice it is for, then the debt they came with, then the others; a refund the other way round (#111, ADR 0021)', async () => {
    const client = await registered('Köhnəborc', 'Vüsal', '051 600 77 88')
    const { clientId } = client
    const earlier = await charged(client)
    const rows = [{ ownerName: 'Köhnəborc Vüsal', phone: '051 600 77 88', amount: '40' }]
    const list = async (path: string, method: 'POST' | 'PUT', body: object) =>
      (await practice.request(practice.manager, `/imports/${path}`, { method, body })).json()
    const { key } = (await list('debts/preview', 'POST', { rows })) as { key: string }
    await list(`${uuidv7()}/debts`, 'PUT', { rows, key, fileName: 'borclar.csv', totalMinor: 4000 })
    const today = await charged(client)
    const paymentId = uuidv7()
    const owed = async () =>
      (await accountOf(clientId)).debt.unpaid.map(({ invoiceId, remainderMinor }) => [invoiceId, remainderMinor])
    expect(await owed()).toEqual([
      [null, 4000],
      [earlier.id, 2500],
      [today.id, 2500],
    ])
    const paid = await practice.request(desk, `/invoices/${today.id}/payments/${paymentId}`, {
      method: 'PUT',
      headers: { 'if-match': `"${today.version}"` },
      body: { amountMinor: 7000, owedMinor: 9000, method: 'cash', receivedMinor: null, fiscalReceiptNumber: null },
    })
    expect(paid.status).toBe(200)
    expect(await owed()).toEqual([[earlier.id, 2000]])
    const settled = (await accountOf(clientId)).entries.find((entry) => entry.payment?.id === paymentId)?.payment
      ?.settled
    expect(settled?.map(({ invoiceId, remainderMinor }) => [invoiceId, remainderMinor])).toEqual([
      [today.id, 2500],
      [earlier.id, 500],
      [null, 4000],
    ])
    expect((await refund(paymentId, 4000)).status).toBe(200)
    expect(await owed()).toEqual([
      [null, 1000],
      [earlier.id, 2500],
      [today.id, 2500],
    ])
    expect((await accountOf(clientId)).balanceMinor).toBe(6000)
  })

  /** The balance the ledger's rows add up to, which every scenario ends equal to. */
  const ledgerOf = async (clientId: string) => {
    const { rows } = await migrator.query<{ sum: string }>(
      `select coalesce(sum(amount_minor), 0) as sum from ${schema()}.ledger_entry where client_id = $1`,
      [clientId],
    )
    return Number(rows[0]?.sum)
  }

  it('BL-6: a refund takes what is unused of the payment first, then releases its invoices, the newest first; never more than the payment, and a retry changes nothing (#63)', async () => {
    const client = await registered('Babayev', 'Elçin', '051 600 10 20')
    const { clientId } = client
    const first = await charged(client)
    const second = await charged(client, 2)
    const paymentId = uuidv7()
    await pay(clientId, { amountMinor: 8000, owedMinor: 7500 }, paymentId)
    const payment = (account: ClientAccount) =>
      account.entries.find((entry) => entry.payment?.id === paymentId)?.payment
    expect(payment(await accountOf(clientId))).toMatchObject({
      unusedMinor: 500,
      settled: [
        { invoiceId: second.id, number: second.number, remainderMinor: 5000 },
        { invoiceId: first.id, number: first.number, remainderMinor: 2500 },
      ],
    })

    const above = await refund(paymentId, 8001)
    expect(above.status).toBe(409)
    expect(await above.json()).toMatchObject({ errors: [{ path: ['amountMinor'], code: 'refund_above' }] })
    const refundId = uuidv7()
    const response = await refund(paymentId, 1500, { refundId, method: 'card' })
    expect(response.status).toBe(200)
    const account = (await response.json()) as ClientAccount
    expect(account).toMatchObject({
      balanceMinor: 1000,
      debt: { unpaid: [{ invoiceId: second.id, remainderMinor: 1000 }], prepaymentMinor: 0 },
    })
    expect(account.entries.at(-1)).toMatchObject({
      kind: 'refund',
      amountMinor: 1500,
      balanceAfterMinor: 1000,
      payment: { id: refundId, method: 'card', unusedMinor: 0, settled: [] },
      reason: 'Typed wrong',
    })
    expect(payment(account)).toMatchObject({
      unusedMinor: 0,
      settled: [{ remainderMinor: 4000 }, { remainderMinor: 2500 }],
    })
    expect(await (await refund(paymentId, 1500, { refundId, method: 'card' })).json()).toEqual(account)
    expect((await refund(paymentId, 1400, { refundId, method: 'card' })).status).toBe(409)
    expect((await refund(paymentId, 1500, { refundId, method: 'card', reason: 'Another' })).status).toBe(409)
    expect((await refund(refundId, 100)).status).toBe(404)

    // The rest of it, twice at once: one is given back.
    const both = await Promise.all([refund(paymentId, 6500), refund(paymentId, 6500)])
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409])
    expect(await accountOf(clientId)).toMatchObject({ balanceMinor: 7500, debt: { prepaymentMinor: 0 } })
    expect(await ledgerOf(clientId)).toBe(7500)
  })

  it('BL-5: what a client paid ahead elsewhere settles what a refund released (#63)', async () => {
    const client = await registered('Nəbiyev', 'Orxan', '051 600 10 30')
    const { clientId } = client
    const paid = uuidv7()
    await charged(client)
    await pay(clientId, { amountMinor: 2500, owedMinor: 2500 }, paid)
    await pay(clientId, { amountMinor: 1000, owedMinor: 0 })
    expect(await (await refund(paid, 2500)).json()).toMatchObject({
      balanceMinor: 1500,
      debt: { unpaid: [{ remainderMinor: 1500 }], prepaymentMinor: 0 },
    })
  })

  const correct = (invoice: Invoice, { id = uuidv7(), version = invoice.version, login = desk } = {}) =>
    practice.request(login, `/invoices/${invoice.id}/correct`, {
      method: 'POST',
      headers: { 'if-match': `"${version}"` },
      body: { id, reason: 'Wrong service' },
    })

  it('BL-6: an issued invoice is corrected by a draft with its lines, itself left void and readable; what was paid of it settles the new one when issued (#63)', async () => {
    const client = await registered('Rzayev', 'Samir', '051 600 10 40')
    const { clientId } = client
    const wrong = await charged(client, 2)
    await pay(clientId, { amountMinor: 3000, owedMinor: 5000 })
    const issued = (await (await practice.request(desk, `/invoices/${wrong.id}`)).json()) as Invoice
    expect((await correct(issued, { version: 1 })).status).toBe(412)
    const id = uuidv7()
    const response = await correct(issued, { id })
    expect(response.status).toBe(200)
    const draft = (await response.json()) as Invoice
    expect(draft).toMatchObject({
      id,
      status: 'draft',
      number: null,
      visitId: wrong.visitId,
      totalMinor: 5000,
      paidMinor: 3000,
      replaces: { id: wrong.id, number: wrong.number, reason: 'Wrong service' },
      lines: [{ serviceId: consultation, quantity: 2, unitPriceMinor: 2500 }],
    })
    // A retry answers the same; a draft is edited, not corrected.
    expect(await (await correct(issued, { id })).json()).toEqual(draft)
    expect((await correct(draft)).status).toBe(409)
    expect((await correct(issued)).status).toBe(412)
    expect(await (await practice.request(desk, `/invoices/${wrong.id}`)).json()).toMatchObject({
      status: 'void',
      number: wrong.number,
      issuedAt: wrong.issuedAt,
      lines: wrong.lines,
      totalMinor: 5000,
      paidMinor: 0,
      replaces: null,
    })
    const visitInvoice = await practice.request(desk, `/visits/${wrong.visitId}/invoice`)
    expect(await visitInvoice.json()).toEqual({ invoice: draft })
    expect(await accountOf(clientId)).toMatchObject({
      balanceMinor: -3000,
      debt: { unpaid: [], prepaymentMinor: 0, held: [{ invoiceId: id, amountMinor: 3000 }] },
    })

    const change = async (path: string, version: number, method: 'POST' | 'PUT', body?: unknown) => {
      const changed = await practice.request(desk, `/invoices/${id}${path}`, {
        method,
        headers: { 'if-match': `"${version}"` },
        ...(body === undefined ? {} : { body }),
      })
      expect(changed.status).toBe(200)
      return (await changed.json()) as Invoice
    }
    const fixed = await change(`/lines/${draft.lines[0]?.id}/quantity`, draft.version, 'PUT', { quantity: 1 })
    expect(await change('/issue', fixed.version, 'POST')).toMatchObject({
      number: String(Number(wrong.number) + 1),
      totalMinor: 2500,
      paidMinor: 2500,
      remainderMinor: 0,
    })
    const account = await accountOf(clientId)
    expect(account).toMatchObject({ balanceMinor: -500, debt: { unpaid: [], prepaymentMinor: 500 } })
    expect(account.entries.map(({ kind, amountMinor, reason }) => [kind, amountMinor, reason])).toEqual([
      ['charge', 5000, null],
      ['payment', -3000, null],
      ['charge_reversal', -5000, 'Wrong service'],
      ['charge', 2500, null],
    ])
    expect(await ledgerOf(clientId)).toBe(-500)
  })

  it('BL-5: what was paid of an invoice being corrected waits for the draft in its place, whatever else the client owes and pays; a refund takes it back first (#63)', async () => {
    const client = await registered('Tağıyev', 'Vüqar', '051 600 10 60')
    const { clientId } = client
    const wrong = await charged(client)
    const paymentId = uuidv7()
    await pay(clientId, { amountMinor: 2500, owedMinor: 2500 }, paymentId)
    const other = await charged(client, 2)
    const { version } = (await (await practice.request(desk, `/invoices/${wrong.id}`)).json()) as Invoice
    const draft = (await (await correct(wrong, { version })).json()) as Invoice
    const held = [{ invoiceId: draft.id, amountMinor: 2500 }]
    expect(await accountOf(clientId)).toMatchObject({
      balanceMinor: 2500,
      debt: { unpaid: [{ invoiceId: other.id, remainderMinor: 5000 }], prepaymentMinor: 0, held },
    })
    // A payment settles what is owed now, and leaves what is held.
    const paid = await pay(clientId, { amountMinor: 1000, owedMinor: 5000 })
    expect(await paid.json()).toMatchObject({
      debt: { unpaid: [{ invoiceId: other.id, remainderMinor: 4000 }], prepaymentMinor: 0, held },
    })
    expect(await (await refund(paymentId, 500)).json()).toMatchObject({
      debt: { unpaid: [{ remainderMinor: 4000 }], held: [{ invoiceId: draft.id, amountMinor: 2000 }] },
    })
    // Paid as a draft: what it still needs, and the rest of the debt, are what the desk read.
    const response = await practice.request(desk, `/invoices/${draft.id}/payments/${uuidv7()}`, {
      method: 'PUT',
      headers: { 'if-match': `"${draft.version}"` },
      body: { amountMinor: 500, method: 'cash', receivedMinor: null, owedMinor: 4500, fiscalReceiptNumber: null },
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ id: draft.id, status: 'issued', paidMinor: 2500, remainderMinor: 0 })
    expect(await accountOf(clientId)).toMatchObject({
      balanceMinor: 4000,
      debt: { unpaid: [{ invoiceId: other.id, remainderMinor: 4000 }], prepaymentMinor: 0, held: [] },
    })
    expect(await ledgerOf(clientId)).toBe(4000)
  })

  it('BL-5: each of two corrections holds what still stood of its own invoice, whatever was refunded before or after (#63)', async () => {
    const client = await registered('Orucov', 'Emin', '051 600 10 80')
    const { clientId } = client
    const first = await charged(client, 2)
    const second = await charged(client, 2)
    const paymentId = uuidv7()
    await pay(clientId, { amountMinor: 10_000, owedMinor: 10_000 }, paymentId)
    // Of the newest invoice, the second.
    expect((await refund(paymentId, 2000)).status).toBe(200)
    const inPlaceOf = async ({ id }: Invoice) => {
      const read = (await (await practice.request(desk, `/invoices/${id}`)).json()) as Invoice
      const response = await correct(read)
      expect(response.status).toBe(200)
      return (await response.json()) as Invoice
    }
    const secondDraft = await inPlaceOf(second)
    const firstDraft = await inPlaceOf(first)
    const heldOf = async (draft: Invoice) =>
      (await accountOf(clientId)).debt.held.find(({ invoiceId }) => invoiceId === draft.id)?.amountMinor
    expect([await heldOf(firstDraft), await heldOf(secondDraft)]).toEqual([5000, 3000])
    // The newest draft gives back first; nothing is owed again.
    const refunded = (await (await refund(paymentId, 6000)).json()) as ClientAccount
    expect(refunded).toMatchObject({ balanceMinor: -2000, debt: { unpaid: [], prepaymentMinor: 0 } })
    expect([await heldOf(firstDraft), await heldOf(secondDraft)]).toEqual([undefined, 2000])
    // Paid as the desk reads it: nothing is held for this one any more.
    const issued = await practice.request(desk, `/invoices/${firstDraft.id}/payments/${uuidv7()}`, {
      method: 'PUT',
      headers: { 'if-match': `"${firstDraft.version}"` },
      body: { amountMinor: 1000, method: 'cash', receivedMinor: null, owedMinor: 5000, fiscalReceiptNumber: null },
    })
    expect(await issued.json()).toMatchObject({ paidMinor: 1000, remainderMinor: 4000 })
    expect(await accountOf(clientId)).toMatchObject({
      balanceMinor: 2000,
      debt: { unpaid: [{ remainderMinor: 4000 }], prepaymentMinor: 0, held: [{ amountMinor: 2000 }] },
    })
    expect(await ledgerOf(clientId)).toBe(2000)
  })

  it('a correction and Cancel visit at once end one after the other, never in a deadlock (#63)', async () => {
    const client = await registered('Ağayev', 'İlkin', '051 600 10 90')
    for (let round = 0; round < 8; round += 1) {
      const wrong = await charged(client)
      const [corrected, cancelled] = await Promise.all([
        correct(wrong),
        practice.request(vet, `/visits/${wrong.visitId}/cancel`, { method: 'POST', headers: { 'if-match': '"1"' } }),
      ])
      expect([corrected.status, cancelled.status]).toEqual([200, 409])
    }
  })

  it('ADR 0012: a visit whose invoice is being corrected is not cancelled, and a payment for the void one is stale (#63)', async () => {
    const client = await registered('Qasımov', 'Rauf', '051 600 10 70')
    const wrong = await charged(client)
    expect((await correct(wrong)).status).toBe(200)
    const cancelled = await practice.request(vet, `/visits/${wrong.visitId}/cancel`, {
      method: 'POST',
      headers: { 'if-match': '"1"' },
    })
    expect(cancelled.status).toBe(409)
    expect(await cancelled.json()).toMatchObject({ title: "The visit's invoice is issued" })
    const late = await practice.request(desk, `/invoices/${wrong.id}/payments/${uuidv7()}`, {
      method: 'PUT',
      headers: { 'if-match': `"${wrong.version}"` },
      body: { amountMinor: 500, method: 'cash', receivedMinor: null, owedMinor: 2500, fiscalReceiptNumber: null },
    })
    expect(late.status).toBe(412)
  })

  it('only a manager or a receptionist refunds; a vet corrects an invoice, a groomer neither (#63)', async () => {
    const client = await registered('Seyidov', 'Fuad', '051 600 10 50')
    const paymentId = uuidv7()
    const invoice = await charged(client)
    await pay(client.clientId, { amountMinor: 1000, owedMinor: 2500 }, paymentId)
    expect((await refund(paymentId, 100, { login: vet })).status).toBe(403)
    expect((await refund(paymentId, 100, { reason: ' ' })).status).toBe(400)
    expect((await correct(invoice, { login: groomer })).status).toBe(403)
    const { version } = (await (await practice.request(vet, `/invoices/${invoice.id}`)).json()) as Invoice
    expect((await correct(invoice, { login: vet, version })).status).toBe(200)
  })

  it('a groomer reads none of it and takes nothing; an unknown client is not found', async () => {
    const { clientId } = await registered('Əsədov', 'Murad', '051 333 22 11')
    for (const [what, response] of [
      ['search', await practice.request(groomer, '/clients/search', { method: 'POST', body: { text: '' } })],
      ['account', await practice.request(groomer, `/clients/${clientId}/account`)],
      ['payment', await pay(clientId, { amountMinor: 100, owedMinor: 0 }, uuidv7(), groomer)],
      ['receipt', await record(uuidv7(), '1', null, uuidv7(), groomer)],
    ] as const) {
      expect(response.status, what).toBe(403)
    }
    expect((await practice.request(desk, `/clients/${uuidv7()}/account`)).status).toBe(404)
    expect((await pay(uuidv7(), { amountMinor: 100, owedMinor: 0 })).status).toBe(404)
  })
})
