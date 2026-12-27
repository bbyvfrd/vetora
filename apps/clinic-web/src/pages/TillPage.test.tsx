import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { StaffRole, Till } from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { dismissToast, formatDate } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { axeOptions, meOf, renderApp, stubApi, violationsOf } from '../test-support'
import { dayAfter, practiceToday } from '../time'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const me = meOf()
const practicePath = `/api/p/${me.practice.id}`
const today = practiceToday(me.practice.timeZone)
const staffOf = (role: StaffRole, language: Language = 'en') =>
  meOf({ language, practice: { ...me.practice, roles: [role] } })

const aysel = { id: '019a3f00-0000-7000-8000-0000000000d1', displayName: 'Aysel Quliyeva' }

/** A day with 50,00 ₼ paid in cash, 10,00 ₼ of it given back, and 20,00 ₼ by card, all taken today. */
const tillOf = (day: string): Till => ({
  day,
  closable: true,
  currency: 'AZN',
  totals: { cashMinor: 4000, cardMinor: 2000, transferMinor: 0 },
  payments: [[-1000, 'cash', null] as const, [2000, 'card', null] as const, [5000, 'cash', '0077'] as const].map(
    ([amountMinor, method, fiscalReceiptNumber], index) => ({
      id: `019a3f00-0000-7000-8000-00000000aa0${index}`,
      occurredAt: `${today}T05:40:00.000Z`,
      amountMinor,
      method,
      client: {
        id: '019a3f00-0000-7000-8000-00000000c1e1',
        firstName: 'Tural',
        lastName: 'Quliyev',
        patronymic: null,
      },
      receivedBy: aysel,
      fiscalReceiptNumber,
    }),
  ),
  close: null,
  openDays: [],
})

const words = {
  az: {
    title: 'Kassa',
    totals: 'Günün yekunu',
    payments: 'Günün ödənişləri',
    close: 'Günü bağla',
    expected: 'Günün nağd pulu: 40,00 ₼',
    counted: 'Sayılmış nağd pul, ₼',
    short: 'Çatışmır: 0,50 ₼',
    difference: 'Fərq',
    note: 'Qeyd',
    amount: 'Məbləği manatla daxil edin, məsələn 25,50',
    toast: 'Gün bağlandı',
    closed: 'Gün bağlanıb',
    closedBy: 'Bağlayan',
    refund: ['09:40', 'Quliyev Tural', 'Nağd', 'Aysel Quliyeva', '', '−10,00'],
  },
  ru: {
    title: 'Касса',
    totals: 'Итоги дня',
    payments: 'Оплаты за день',
    close: 'Закрыть день',
    expected: 'Наличные за день: 40,00 ₼',
    counted: 'Наличные по подсчёту, ₼',
    short: 'Недостача: 0,50 ₼',
    difference: 'Расхождение',
    note: 'Заметка',
    amount: 'Введите сумму в манатах, например 25,50',
    toast: 'День закрыт',
    closed: 'День закрыт',
    closedBy: 'Кто закрыл',
    refund: ['09:40', 'Quliyev Tural', 'Наличные', 'Aysel Quliyeva', '', '−10,00'],
  },
  en: {
    title: 'Till',
    totals: 'Day totals',
    payments: 'Payments of the day',
    close: 'Close day',
    expected: 'Cash for the day: AZN 40.00',
    counted: 'Cash counted, AZN',
    short: 'Short by AZN 0.50',
    difference: 'Difference',
    note: 'Note',
    amount: 'Enter the amount in manat, such as 25.50',
    toast: 'Day closed',
    closed: 'Day closed',
    closedBy: 'Closed by',
    refund: ['09:40', 'Quliyev Tural', 'Cash', 'Aysel Quliyeva', '', '−10.00'],
  },
} as const satisfies Record<Language, unknown>

/** The till's routes, with the day kept as the API keeps it; `refuse` answers the next close instead. */
function stubTillApi(server: { till: Till; refuse?: () => Response }, who = staffOf('receptionist')) {
  return stubApi(fetchMock, {
    'GET /api/me': () => Response.json(who),
    [`GET ${practicePath}/visits`]: () => Response.json({ day: today, visits: [] }),
    [`GET ${practicePath}/till`]: () => Response.json(server.till),
    [`PUT ${practicePath}/till/closes/*`]: (body) => {
      const refused = server.refuse?.()
      server.refuse = undefined
      if (refused) return refused
      const { countedCashMinor, expectedCashMinor, note } = body as {
        countedCashMinor: number
        expectedCashMinor: number
        note: string | null
      }
      server.till = {
        ...server.till,
        close: {
          id: '019a3f00-0000-7000-8000-00000000cc01',
          countedCashMinor,
          differenceMinor: countedCashMinor - expectedCashMinor,
          note,
          closedBy: aysel,
          closedAt: '2026-10-27T15:00:00.000Z',
        },
      }
      return Response.json(server.till)
    },
  })
}

/** The 409 of a close, naming the field it is about. */
const refusal = (path: string, code: string) =>
  Response.json(
    { title: 'Refused', status: 409, errors: [{ path: [path], code, message: 'Read the day again' }] },
    { status: 409 },
  )

const read = (element: HTMLElement) => (element.textContent ?? '').replaceAll('\u00a0', ' ')

describe('The till (#64, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    dismissToast()
  })

  it.each(languages)(
    'in %s: the day by method with its payments; Close day says the difference as the cash is typed, and the closed day shows who closed it and the difference; axe finds no violation',
    async (language) => {
      const asked = stubTillApi({ till: tillOf(today) }, staffOf('receptionist', language))
      setLanguage(language)
      const user = userEvent.setup()
      renderApp('/till')
      const w = words[language]
      await screen.findByRole('heading', { level: 1, name: w.title })
      const totals = await screen.findByRole('group', { name: w.totals })
      expect(read(totals)).toMatch(/40[.,]00.*20[.,]00.*0[.,]00/)
      const rows = within(screen.getByRole('table', { name: w.payments })).getAllByRole('row')
      expect(
        within(rows[1] as HTMLElement)
          .getAllByRole('cell')
          .map(read),
      ).toEqual(w.refund)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await user.click(screen.getByRole('button', { name: w.close }))
      const dialog = within(await screen.findByRole('dialog'))
      expect(dialog.getByText(w.expected)).toBeInTheDocument()
      await user.click(dialog.getByRole('button', { name: w.close }))
      expect(await dialog.findByText(w.amount)).toBeInTheDocument()
      await user.type(dialog.getByRole('textbox', { name: w.counted }), '39.50')
      expect(dialog.getByText(`${w.difference}: ${w.short}`)).toBeInTheDocument()
      await user.type(dialog.getByRole('textbox', { name: w.note }), 'Xırda pul')
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      await user.click(dialog.getByRole('button', { name: w.close }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(asked.find(({ method }) => method === 'PUT')?.body).toEqual({
        day: today,
        expectedCashMinor: 4000,
        countedCashMinor: 3950,
        note: 'Xırda pul',
      })
      const facts = read((await screen.findByText(w.closedBy)).closest('dl') as HTMLElement)
      expect(facts).toContain(`${w.difference}${w.short}`)
      expect(facts).toContain(`${w.closedBy}Aysel Quliyeva`)
      expect(facts).toContain(`${formatDate('2026-10-27').replaceAll('\u00a0', ' ')}, 19:00`)
      expect(screen.getAllByText(w.toast).length).toBeGreaterThan(0)
      expect(screen.queryByRole('button', { name: w.close })).toBeNull()
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )

  it('#77: a sale to nobody named is told as a sale', async () => {
    const till = tillOf(today)
    stubTillApi({ till: { ...till, payments: till.payments.map((payment) => ({ ...payment, client: null })) } })
    setLanguage('en')
    renderApp('/till')
    expect((await screen.findAllByRole('cell', { name: 'Sale' })).length).toBe(3)
  })

  it('cash taken while the person counted is said, with the new amount, and what was typed stays', async () => {
    const server: Parameters<typeof stubTillApi>[0] = { till: tillOf(today) }
    server.refuse = () => {
      server.till = { ...server.till, totals: { ...server.till.totals, cashMinor: 4500 } }
      return refusal('expectedCashMinor', 'cash_changed')
    }
    const asked = stubTillApi(server)
    setLanguage('en')
    const user = userEvent.setup()
    renderApp('/till')
    await user.click(await screen.findByRole('button', { name: 'Close day' }))
    const dialog = within(await screen.findByRole('dialog'))
    await user.type(dialog.getByRole('textbox', { name: 'Cash counted, AZN' }), '45')
    await user.click(dialog.getByRole('button', { name: 'Close day' }))
    expect(await dialog.findByText("The day's cash has changed")).toBeInTheDocument()
    expect(dialog.getByText('Cash for the day: AZN 45.00')).toBeInTheDocument()
    expect(dialog.getByText('Difference: No difference')).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Close day' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(asked.at(-1)?.body).toMatchObject({ expectedCashMinor: 4500, countedCashMinor: 4500, note: null })
  })

  it('reading the day again behind the dialog, or failing to, changes nothing in it: it closes against the cash the person read', async () => {
    const server = { till: tillOf(today) }
    const asked = stubTillApi(server)
    setLanguage('en')
    const user = userEvent.setup()
    const { queryClient } = renderApp('/till')
    await user.click(await screen.findByRole('button', { name: 'Close day' }))
    const dialog = within(await screen.findByRole('dialog'))
    await user.type(dialog.getByRole('textbox', { name: 'Cash counted, AZN' }), '40')
    server.till = { ...server.till, totals: { ...server.till.totals, cashMinor: 4500 } }
    await queryClient.refetchQueries({ queryKey: ['till'] })
    await waitFor(() => expect(read(document.body)).toContain('45.00'))
    expect(dialog.getByText('Cash for the day: AZN 40.00')).toBeInTheDocument()

    const answer = fetchMock.getMockImplementation() as typeof fetch
    fetchMock.mockImplementation(async () => new Response(null, { status: 503 }))
    await queryClient.refetchQueries({ queryKey: ['till'] })
    expect(await screen.findByText('This page could not be loaded')).toBeInTheDocument()
    expect(dialog.getByRole('textbox', { name: 'Cash counted, AZN' })).toHaveValue('40')
    fetchMock.mockImplementation(answer)
    await user.click(dialog.getByRole('button', { name: 'Close day' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(asked.at(-1)?.body).toMatchObject({ expectedCashMinor: 4000, countedCashMinor: 4000 })
  })

  it('a try whose answer was lost, sent again with another count, says that the first was saved', async () => {
    const server: Parameters<typeof stubTillApi>[0] = { till: tillOf(today) }
    const asked = stubTillApi(server)
    setLanguage('en')
    const user = userEvent.setup()
    renderApp('/till')
    await user.click(await screen.findByRole('button', { name: 'Close day' }))
    const dialog = within(await screen.findByRole('dialog'))
    await user.type(dialog.getByRole('textbox', { name: 'Cash counted, AZN' }), '40')
    server.refuse = () => new Response(null, { status: 504 })
    await user.click(dialog.getByRole('button', { name: 'Close day' }))
    expect(await dialog.findByText('The changes could not be saved')).toBeInTheDocument()
    const id = asked.at(-1)?.path.split('/').at(-1) as string
    server.refuse = () => {
      const at = '2026-10-27T15:00:00.000Z'
      const kept = { countedCashMinor: 4000, differenceMinor: 0, note: null, closedBy: aysel, closedAt: at }
      server.till = { ...server.till, close: { id, ...kept } }
      return Response.json({ title: 'The close id is another close', status: 409 }, { status: 409 })
    }
    await user.type(dialog.getByRole('textbox', { name: 'Cash counted, AZN' }), '.5')
    await user.click(dialog.getByRole('button', { name: 'Close day' }))
    expect(read(await dialog.findByText(/Your earlier try was saved/))).toContain('Cash counted: AZN 40.00')
  })

  it('once today is closed, says the day that money counts in now and opens it, each payment with the date it was taken', async () => {
    const close = {
      id: '019a3f00-0000-7000-8000-00000000cc01',
      countedCashMinor: 4000,
      differenceMinor: 0,
      note: null,
      closedBy: aysel,
      closedAt: '2026-10-27T15:00:00.000Z',
    }
    const tomorrow = dayAfter(today)
    const server = { till: { ...tillOf(today), close } as Till }
    stubTillApi(server)
    setLanguage('en')
    const user = userEvent.setup()
    renderApp('/till')
    const next = await screen.findByRole('button', { name: /^Payments taken now count on/ })
    expect(read(next)).toBe(`Payments taken now count on: ${formatDate(tomorrow).replaceAll('\u00a0', ' ')}`)
    server.till = { ...tillOf(tomorrow), closable: false }
    await user.click(next)
    expect(screen.getByRole('textbox', { name: /^Day/ })).toHaveValue(tomorrow.split('-').reverse().join('/'))
    const taken = `${formatDate(today).replaceAll('\u00a0', ' ')}, 09:40`
    await waitFor(() => expect(screen.getAllByRole('cell').map(read)).toContain(taken))
    expect(screen.queryByRole('button', { name: 'Close day' })).toBeNull()
  })

  it('a day a colleague closed meanwhile says so and closes no more', async () => {
    const refuse = () => refusal('day', 'day_closed')
    stubTillApi({ till: tillOf(today), refuse })
    setLanguage('en')
    const user = userEvent.setup()
    renderApp('/till')
    await user.click(await screen.findByRole('button', { name: 'Close day' }))
    const dialog = within(await screen.findByRole('dialog'))
    await user.type(dialog.getByRole('textbox', { name: 'Cash counted, AZN' }), '40')
    await user.click(dialog.getByRole('button', { name: 'Close day' }))
    expect(await dialog.findByText('The day is already closed')).toBeInTheDocument()
    expect(dialog.queryByRole('button', { name: 'Close day' })).toBeNull()
  })

  it('names the days that were never closed, each opening its day', async () => {
    const forgotten = '2026-10-20'
    stubTillApi({ till: { ...tillOf(today), openDays: [forgotten] } })
    setLanguage('en')
    const user = userEvent.setup()
    renderApp('/till')
    await screen.findByText('Days not closed')
    await user.click(screen.getByRole('button', { name: formatDate(forgotten) }))
    expect(screen.getByRole('textbox', { name: /^Day/ })).toHaveValue('20/10/2026')
    expect(await screen.findByText('Payments of the day', { selector: 'h2, h3' })).toBeInTheDocument()
  })

  it.each(['veterinarian', 'assistant', 'groomer'] as const)('a %s is sent home', async (role) => {
    stubTillApi({ till: tillOf(today) }, staffOf(role))
    setLanguage('en')
    const { router } = renderApp('/till')
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(screen.queryByRole('link', { name: 'Till' })).toBeNull()
  })
})
