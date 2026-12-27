import type { Till } from '@vetora/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from '../platform/db/migrator.js'
import { databaseTestsEnabled, resetTestDatabase, testDatabaseUrls } from '../platform/db/test-support.js'
import { uuidv7 } from '../platform/ids.js'
import { type ApiPractice, type Login, provisionApiPractice } from '../test-support.js'

/**
 * The till through the API (#64; spec #59, stories 15 to 18), seam 2: the day's totals and payments, its close, and what
 * is taken after it. A practice has one location here, and a day is closed once, so the cases are one evening in order.
 */
describe.skipIf(!databaseTestsEnabled())('the till (#64, seam 2)', () => {
  let practice: ApiPractice
  let vet: Login
  let assistant: Login
  let groomer: Login
  let desk: Login
  let clientId: string

  beforeAll(async () => {
    const urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    vet = await practice.addStaff('leyla', ['veterinarian'], { name: 'Leyla Həsənova' })
    assistant = await practice.addStaff('orxan', ['assistant'], { name: 'Orxan Babayev' })
    groomer = await practice.addStaff('nigar', ['groomer'], { name: 'Nigar Əliyeva' })
    desk = await practice.addStaff('aysel', ['receptionist'], { name: 'Aysel Quliyeva' })
    const { species } = (await (await practice.request(desk, '/species')).json()) as { species: { id: string }[] }
    clientId = uuidv7()
    const registered = await practice.request(desk, '/registrations', {
      method: 'PUT',
      body: {
        client: {
          type: 'new',
          id: clientId,
          firstName: 'Tural',
          lastName: 'Quliyev',
          phone: '051 222 33 44',
          preferredLanguage: 'az',
        },
        patient: { type: 'new', id: uuidv7(), name: 'Şəkər', speciesId: species[0]?.id, sex: 'female' },
      },
    })
    expect(registered.status).toBe(200)
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
  })

  /** What the client pays ahead: a payment needs no invoice. */
  const pay = (amountMinor: number, method = 'cash', { paymentId = uuidv7(), receipt = null as string | null } = {}) =>
    practice.request(desk, `/clients/${clientId}/payments/${paymentId}`, {
      method: 'PUT',
      body: { amountMinor, method, receivedMinor: null, owedMinor: 0, fiscalReceiptNumber: receipt },
    })
  const till = async (day?: string) => {
    const response = await practice.request(desk, `/till${day ? `?day=${day}` : ''}`)
    expect(response.status).toBe(200)
    return (await response.json()) as Till
  }
  const close = (body: Record<string, unknown>, { closeId = uuidv7(), login = desk } = {}) =>
    practice.request(login, `/till/closes/${closeId}`, { method: 'PUT', body: { note: null, ...body } })
  const after = (day: string) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10)

  it('only a manager or a receptionist reads the till or closes a day', async () => {
    const { day } = await till()
    for (const login of [vet, assistant, groomer]) {
      expect((await practice.request(login, '/till')).status).toBe(403)
      expect((await close({ day, expectedCashMinor: 0, countedCashMinor: 0 }, { login })).status).toBe(403)
    }
  })

  it("the day's payments less its refunds by method; closed once with the cash counted, against the cash that was read", async () => {
    const paymentId = uuidv7()
    const paid = async (payment: Promise<Response>) => expect((await payment).status).toBe(200)
    await paid(pay(5000, 'cash', { paymentId, receipt: '0077' }))
    await paid(
      practice.request(desk, `/clients/${clientId}/payments/${uuidv7()}`, {
        method: 'PUT',
        body: { amountMinor: 2000, method: 'card', receivedMinor: null, owedMinor: -5000, fiscalReceiptNumber: null },
      }),
    )
    await paid(
      practice.request(desk, `/payments/${paymentId}/refunds/${uuidv7()}`, {
        method: 'PUT',
        body: { amountMinor: 1000, method: 'cash', reason: 'Typed wrong' },
      }),
    )
    const open = await till()
    expect(open).toMatchObject({
      closable: true,
      currency: 'AZN',
      totals: { cashMinor: 4000, cardMinor: 2000, transferMinor: 0 },
      close: null,
      openDays: [],
    })
    expect(open.payments.map(({ amountMinor, method }) => [amountMinor, method])).toEqual([
      [-1000, 'cash'],
      [2000, 'card'],
      [5000, 'cash'],
    ])
    expect(open.payments.at(-1)).toMatchObject({
      client: { lastName: 'Quliyev' },
      receivedBy: { displayName: 'Aysel Quliyeva' },
      fiscalReceiptNumber: '0077',
    })

    const { day } = open
    const changed = await close({ day, expectedCashMinor: 5000, countedCashMinor: 5000 })
    expect(changed.status).toBe(409)
    expect(await changed.json()).toMatchObject({ errors: [{ path: ['expectedCashMinor'], code: 'cash_changed' }] })
    const early = await close({ day: after(day), expectedCashMinor: 0, countedCashMinor: 0 })
    expect(early.status).toBe(409)
    expect(await early.json()).toMatchObject({ errors: [{ code: 'day_to_come' }] })

    const closeId = uuidv7()
    const count = { day, expectedCashMinor: 4000, countedCashMinor: 3950, note: 'Change given' }
    const closed = await close(count, { closeId })
    expect(closed.status).toBe(200)
    const answer = (await closed.json()) as Till
    expect(answer.close).toMatchObject({
      id: closeId,
      countedCashMinor: 3950,
      differenceMinor: -50,
      note: 'Change given',
      closedBy: { displayName: 'Aysel Quliyeva' },
    })
    // The same close again changes nothing; another of the day is refused, and so is this id with another count.
    expect(await (await close(count, { closeId })).json()).toEqual(answer)
    expect((await close({ ...count, countedCashMinor: 4000 }, { closeId })).status).toBe(409)
    const second = await close(count)
    expect(second.status).toBe(409)
    expect(await second.json()).toMatchObject({ errors: [{ code: 'day_closed' }] })
  })

  it('what is taken after the close counts in the next day', async () => {
    const { day } = await till()
    const late = await practice.request(desk, `/clients/${clientId}/payments/${uuidv7()}`, {
      method: 'PUT',
      body: { amountMinor: 700, method: 'cash', receivedMinor: null, owedMinor: -6000, fiscalReceiptNumber: null },
    })
    expect(late.status).toBe(200)
    expect((await till()).payments).toHaveLength(3)
    expect(await till(after(day))).toMatchObject({
      closable: false,
      totals: { cashMinor: 700, cardMinor: 0, transferMinor: 0 },
      payments: [{ amountMinor: 700 }],
      close: null,
    })
  })
})
