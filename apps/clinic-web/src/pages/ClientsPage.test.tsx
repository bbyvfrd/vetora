import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ClientAccount, ClientsFound } from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { axeOptions, meOf, problemAnswer, renderApp, stubApi, violationsOf } from '../test-support'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const me = meOf()
const practicePath = `/api/p/${me.practice.id}`
const clientId = '019a3f00-0000-7000-8000-00000000c1e1'
const visitId = '019a3f00-0000-7000-8000-0000000000f1'
const paymentId = '019a3f00-0000-7000-8000-00000000d1d1'
const aysel = {
  id: clientId,
  firstName: 'Aysel',
  lastName: 'Məmmədova',
  patronymic: null,
  phone: '+994501234567',
}

/** Text as a person reads it: the money format's no-break spaces as plain ones. */
const read = (element: HTMLElement) => element.textContent?.replaceAll('\u00a0', ' ')
const rowsOf = (table: HTMLElement) =>
  within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell').map(read))

const invoice = (number: string) => ({ id: `019a3f00-0000-7000-8000-0000000001a${number.at(-1)}`, number, visitId })

/** Aysel's account: 43,50 ₼ charged, 20,00 ₼ paid by card with no receipt number yet, 15,00 ₼ charged. */
function accountOf(): ClientAccount {
  const paid = {
    id: paymentId,
    method: 'card' as const,
    receivedBy: { id: me.id, displayName: 'Aysel Quliyeva' },
    fiscalReceipt: null,
  }
  return {
    client: aysel,
    balanceMinor: 3850,
    debt: {
      unpaid: [
        {
          invoiceId: invoice('41').id,
          visitId,
          number: '41',
          issuedAt: '2026-10-01T06:00:00.000Z',
          remainderMinor: 2350,
        },
        {
          invoiceId: invoice('52').id,
          visitId,
          number: '52',
          issuedAt: '2026-10-20T06:00:00.000Z',
          remainderMinor: 1500,
        },
      ],
      prepaymentMinor: 0,
      currency: 'AZN',
    },
    entries: [
      {
        id: '019a3f00-0000-7000-8000-00000000e1e1',
        kind: 'charge',
        occurredAt: '2026-10-01T06:00:00.000Z',
        amountMinor: 4350,
        balanceAfterMinor: 4350,
        invoice: invoice('41'),
        payment: null,
      },
      {
        id: '019a3f00-0000-7000-8000-00000000e1e2',
        kind: 'payment',
        occurredAt: '2026-10-01T06:10:00.000Z',
        amountMinor: -2000,
        balanceAfterMinor: 2350,
        invoice: null,
        payment: paid,
      },
      {
        id: '019a3f00-0000-7000-8000-00000000e1e3',
        kind: 'charge',
        occurredAt: '2026-10-20T06:00:00.000Z',
        amountMinor: 1500,
        balanceAfterMinor: 3850,
        invoice: invoice('52'),
        payment: null,
      },
    ],
  }
}

/** The pages' words in each language (the design system glossary and messages, through packages/i18n). */
const words = {
  az: {
    clients: 'Müştərilər',
    search: 'Ad və ya telefon',
    owing: 'Borcu olan müştərilər',
    found: 'Tapılan müştərilər',
    due: (amount: string) => `Borc: ${amount.replace('.', ',')} ₼`,
    nothingOwed: 'Borc yoxdur',
    none: 'Nəticə tapılmadı',
    unpaid: 'Ödənilməmiş hesab-fakturalar',
    entries: 'Hesablaşma tarixçəsi',
    invoice: (number: string) => `Hesab-faktura № ${number}`,
    payment: 'Ödəniş',
    card: 'Kart',
    numbered: (number: string) => `Kassa çeki № ${number}`,
    add: 'Çek nömrəsi əlavə et',
    correct: 'Çek nömrəsini düzəlt',
    number: 'Kassa çekinin nömrəsi',
    save: 'Yadda saxla',
    take: 'Ödəniş qəbul et',
    amount: 'Məbləğ, ₼',
    record: 'Ödənişi qeydə al',
    plain: (amount: string) => amount.replace('.', ','),
  },
  ru: {
    clients: 'Клиенты',
    search: 'Имя или телефон',
    owing: 'Клиенты с долгом',
    found: 'Найденные клиенты',
    due: (amount: string) => `Долг: ${amount.replace('.', ',')} ₼`,
    nothingOwed: 'Долга нет',
    none: 'Ничего не найдено',
    unpaid: 'Неоплаченные счета',
    entries: 'История расчётов',
    invoice: (number: string) => `Счёт № ${number}`,
    payment: 'Оплата',
    card: 'Карта',
    numbered: (number: string) => `Кассовый чек № ${number}`,
    add: 'Добавить номер чека',
    correct: 'Исправить номер чека',
    number: 'Номер кассового чека',
    save: 'Сохранить',
    take: 'Принять оплату',
    amount: 'Сумма, ₼',
    record: 'Провести оплату',
    plain: (amount: string) => amount.replace('.', ','),
  },
  en: {
    clients: 'Clients',
    search: 'Name or phone',
    owing: 'Clients who owe',
    found: 'Clients found',
    due: (amount: string) => `Balance due: AZN ${amount}`,
    nothingOwed: 'Nothing owed',
    none: 'No results',
    unpaid: 'Unpaid invoices',
    entries: 'Account history',
    invoice: (number: string) => `Invoice No. ${number}`,
    payment: 'Payment',
    card: 'Card',
    numbered: (number: string) => `Fiscal receipt No. ${number}`,
    add: 'Add receipt number',
    correct: 'Correct receipt number',
    number: 'Fiscal receipt number',
    save: 'Save',
    take: 'Take payment',
    amount: 'Amount, AZN',
    record: 'Record payment',
    plain: (amount: string) => amount,
  },
} as const satisfies Record<Language, unknown>

/** The two pages' routes, with the account kept as the API keeps it. */
function stubClientsApi(language: Language, server: { account: ClientAccount; receipts?: 'changed' }) {
  const found = (text: string): ClientsFound => {
    if (text === '') return { clients: [{ ...aysel, balance: { amountMinor: 3850, currency: 'AZN' } }], more: false }
    if (text === 'tural')
      return {
        clients: [{ ...aysel, id: '019a3f00-0000-7000-8000-00000000c1e2', firstName: 'Tural', balance: null }],
        more: false,
      }
    return { clients: [], more: false }
  }
  return stubApi(fetchMock, {
    'GET /api/me': () => Response.json(meOf({ language })),
    [`GET ${practicePath}/visits`]: () => Response.json({ day: '2026-10-27', visits: [] }),
    [`POST ${practicePath}/clients/search`]: (body) => Response.json(found((body as { text: string }).text)),
    [`GET ${practicePath}/clients/${clientId}/account`]: () => Response.json(server.account),
    [`GET ${practicePath}/clients/${clientId}/debt`]: () => Response.json(server.account.debt),
    [`PUT ${practicePath}/payments/${paymentId}/fiscal-receipts/*`]: (body) => {
      const { number } = body as { number: string }
      const recorded = { id: '019a3f00-0000-7000-8000-00000000f1f1', number: server.receipts ? '999' : number }
      server.account = {
        ...server.account,
        entries: server.account.entries.map((entry) =>
          entry.payment ? { ...entry, payment: { ...entry.payment, fiscalReceipt: recorded } } : entry,
        ),
      }
      return server.receipts ? problemAnswer(409, 'The fiscal receipt changed') : Response.json(recorded)
    },
    [`PUT ${practicePath}/clients/${clientId}/payments/*`]: () => {
      server.account = {
        ...server.account,
        balanceMinor: 0,
        debt: { ...server.account.debt, unpaid: [] },
      }
      return Response.json(server.account)
    },
  })
}

describe('Clients and a client’s page (#62, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    dismissToast()
  })

  it.each(languages)(
    'in %s: who owes comes first, a name is searched in the body, and a row opens the client; axe finds no violation',
    async (language) => {
      const asked = stubClientsApi(language, { account: accountOf() })
      setLanguage(language)
      const user = userEvent.setup()
      const { router } = renderApp('/clients')
      const w = words[language]
      await screen.findByRole('heading', { level: 1, name: w.clients })
      const owing = await screen.findByRole('table', { name: w.owing })
      expect(rowsOf(owing)).toEqual([['Məmmədova Aysel', '+994 50 123 45 67', w.due('38.50')]])
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      const search = screen.getByRole('searchbox', { name: w.search })
      await user.type(search, 'tural')
      expect(rowsOf(await screen.findByRole('table', { name: w.found }))[0]?.[2]).toBe(w.nothingOwed)
      expect(asked.at(-1)).toMatchObject({ method: 'POST', body: { text: 'tural' } })
      await user.type(search, 'x')
      expect(await screen.findByText(w.none)).toBeInTheDocument()

      await user.clear(search)
      await user.click(
        within(await screen.findByRole('table', { name: w.owing })).getAllByRole('row')[1] as HTMLElement,
      )
      expect(await screen.findByRole('heading', { level: 1, name: 'Məmmədova Aysel' })).toBeInTheDocument()
      expect(router.state.location.pathname).toBe(`/clients/${clientId}`)
      // The rail still says where the person is.
      expect(screen.getAllByRole('link', { name: w.clients })[0]).toHaveAttribute('aria-current', 'page')
    },
  )

  it.each(languages)(
    'in %s: the account, newest first with what is owed after each entry; a receipt number is added, then corrected; axe finds no violation',
    async (language) => {
      const asked = stubClientsApi(language, { account: accountOf() })
      setLanguage(language)
      const user = userEvent.setup()
      renderApp(`/clients/${clientId}`)
      const w = words[language]
      const heading = await screen.findByRole('heading', { level: 1, name: 'Məmmədova Aysel' })
      expect(read(heading.parentElement as HTMLElement)).toContain(`+994 50 123 45 67 · ${w.due('38.50')}`)
      expect(rowsOf(screen.getByRole('table', { name: w.unpaid })).map((cells) => [cells[0], cells[2]])).toEqual([
        [w.invoice('41'), w.plain('23.50')],
        [w.invoice('52'), w.plain('15.00')],
      ])
      const entries = () => rowsOf(screen.getByRole('table', { name: w.entries })).map((cells) => cells.slice(1))
      expect(entries()).toEqual([
        [w.invoice('52'), `+${w.plain('15.00')}`, w.plain('38.50')],
        [`${w.payment}${w.card} · Aysel Quliyeva${w.add}`, `−${w.plain('20.00')}`, w.plain('23.50')],
        [w.invoice('41'), `+${w.plain('43.50')}`, w.plain('43.50')],
      ])
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await user.click(screen.getByRole('button', { name: w.add }))
      let dialog = within(await screen.findByRole('dialog', { name: w.add }))
      const number = dialog.getByRole('textbox', { name: w.number })
      await user.click(dialog.getByRole('button', { name: w.save }))
      await waitFor(() => expect(number).toHaveAttribute('aria-invalid', 'true'))
      await user.type(number, '000123')
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      await user.click(dialog.getByRole('button', { name: w.save }))
      await waitFor(() => expect(entries()[1]?.[0]).toContain(w.numbered('000123')))
      expect(asked.find(({ method }) => method === 'PUT')?.body).toEqual({ number: '000123', replacesId: null })

      await user.click(screen.getByRole('button', { name: w.correct }))
      dialog = within(await screen.findByRole('dialog', { name: w.correct }))
      const standing = dialog.getByRole('textbox', { name: w.number })
      expect(standing).toHaveValue('000123')
      await user.clear(standing)
      await user.type(standing, '124')
      await user.click(dialog.getByRole('button', { name: w.save }))
      await waitFor(() => expect(entries()[1]?.[0]).toContain(w.numbered('124')))
      expect(asked.filter(({ method }) => method === 'PUT').at(-1)?.body).toEqual({
        number: '124',
        replacesId: '019a3f00-0000-7000-8000-00000000f1f1',
      })
    },
  )

  it('a number someone else recorded first is said and shown', async () => {
    stubClientsApi('en', { account: accountOf(), receipts: 'changed' })
    setLanguage('en')
    const user = userEvent.setup()
    renderApp(`/clients/${clientId}`)
    await user.click(await screen.findByRole('button', { name: words.en.add }))
    const dialog = within(await screen.findByRole('dialog'))
    await user.type(dialog.getByRole('textbox'), '5')
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    expect(await dialog.findByText('The receipt number has changed')).toBeInTheDocument()
    expect(await screen.findByText(/Fiscal receipt No. 999/)).toBeInTheDocument()
  })

  it.each(languages)(
    'in %s: Take payment with no visit starts at all they owe, takes the receipt number, and the page shows the account it answers',
    async (language) => {
      const asked = stubClientsApi(language, { account: accountOf() })
      setLanguage(language)
      const user = userEvent.setup()
      renderApp(`/clients/${clientId}`)
      const w = words[language]
      await user.click(await screen.findByRole('button', { name: w.take }))
      const dialog = within(await screen.findByRole('dialog', { name: w.take }))
      expect(await dialog.findByRole('textbox', { name: w.amount })).toHaveValue(w.plain('38.50'))
      await user.click(dialog.getByRole('radio', { name: w.card }))
      await user.type(dialog.getByRole('textbox', { name: w.number }), '77')
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      await user.click(dialog.getByRole('button', { name: w.record }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(asked.find(({ method }) => method === 'PUT')?.body).toEqual({
        amountMinor: 3850,
        method: 'card',
        receivedMinor: null,
        owedMinor: 3850,
        fiscalReceiptNumber: '77',
      })
      expect(await screen.findByText(new RegExp(w.nothingOwed))).toBeInTheDocument()
    },
  )
})
