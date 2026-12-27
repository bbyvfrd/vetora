import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Dashboard, RevenueEntries, ShelfBatch } from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { formatDate } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { axeOptions, meOf, renderApp, stubApi, violationsOf } from '../test-support'
import { daysAfter, practiceToday } from '../time'
import { periodOf } from './DashboardPage'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const base = meOf()
const practicePath = `/api/p/${base.practice.id}`
const today = practiceToday(base.practice.timeZone)
const id = (tail: string) => `019a3f00-0000-7000-8000-00000000${tail.padStart(4, '0')}`
const main = { id: base.locations[0]?.id as string, name: 'Nərimanov' }
const second = { id: id('b2'), name: 'Yasamal' }
const managerIn = (language: Language) =>
  meOf({
    language,
    practice: { ...base.practice, roles: ['manager'] },
    locations: [
      { ...main, isDefault: true },
      { ...second, isDefault: false },
    ],
  })

const batch = (number: string, more: Partial<ShelfBatch>): ShelfBatch => ({
  id: id(number),
  number,
  expiryOn: daysAfter(today, 20),
  onHand: 6,
  branchId: main.id,
  place: 'Şkaf',
  product: {
    id: id('a1'),
    names: { az: 'Amoksisillin', ru: 'Амоксициллин', en: 'Amoxicillin' },
    strength: '250 mg',
    unit: 'ml',
  },
  costMinor: 3000,
  ...more,
})

/** 250,00 ₼ invoiced at two branches, 200,00 ₼ of it paid, 73,00 ₼ owed, an old debt and a held payment among it. */
const figures: Dashboard = {
  today,
  period: { from: today, to: today },
  currency: 'AZN',
  branches: [
    {
      ...main,
      revenue: { servicesMinor: 10000, medicinesMinor: 5000, productsMinor: 0 },
      payments: { cashMinor: 9000, cardMinor: 3000, transferMinor: 0 },
      unpaidMinor: 3000,
      stock: { costMinor: 123456, expiredMinor: 3000 },
    },
    {
      ...second,
      revenue: { servicesMinor: 8000, medicinesMinor: 0, productsMinor: 2000 },
      payments: { cashMinor: 6000, cardMinor: 0, transferMinor: 2000 },
      unpaidMinor: 2000,
      stock: { costMinor: 2000, expiredMinor: 0 },
    },
  ],
  debt: { totalMinor: 7300, clients: 2, openingMinor: 4000, heldMinor: 1700 },
  expiring: {
    count: 120,
    batches: [batch('c1', { expiryOn: daysAfter(today, -1) }), batch('c2', { branchId: second.id, onHand: 4 })],
  },
  uncosted: { count: 1, batches: [batch('c3', { costMinor: null })] },
}

const client = { id: id('e1'), firstName: 'Tural', lastName: 'Quliyev', patronymic: null }
const entries: RevenueEntries = {
  more: false,
  entries: [
    {
      id: id('f2'),
      kind: 'charge_reversal',
      occurredAt: `${today}T06:00:00.000Z`,
      branchId: main.id,
      invoice: { id: id('d1'), number: '14', visitId: id('91') },
      client,
      servicesMinor: -2500,
      medicinesMinor: 0,
      productsMinor: 0,
    },
    {
      id: id('f1'),
      kind: 'charge',
      occurredAt: `${today}T05:40:00.000Z`,
      branchId: second.id,
      invoice: { id: id('d2'), number: '15', visitId: null },
      client: null,
      servicesMinor: 0,
      medicinesMinor: 0,
      productsMinor: 2000,
    },
  ],
}

const words = {
  az: {
    title: 'Əsas səhifə',
    revenue: 'Gəlir',
    inAll: 'Yekun göstəricilər',
    debt: 'Müştərilərin borcu',
    expiring: 'İstifadə müddəti bitən və ya keçmiş seriyalar',
    show: 'Hesab-fakturaları göstər',
    invoices: 'Gəliri təşkil edən hesab-fakturalar',
    all: ['Bütün filiallar', '180,00', '50,00', '20,00', '250,00'],
    owed: ['30,00', '20,00', '40,00', '−17,00', '73,00'],
    week: 'Bu həftə',
  },
  ru: {
    title: 'Главная',
    revenue: 'Выручка',
    inAll: 'Главные цифры',
    debt: 'Долг клиентов',
    expiring: 'Серии с истекающим или истёкшим сроком',
    show: 'Показать счета',
    invoices: 'Счета, из которых складывается выручка',
    all: ['Все филиалы', '180,00', '50,00', '20,00', '250,00'],
    owed: ['30,00', '20,00', '40,00', '−17,00', '73,00'],
    week: 'Эта неделя',
  },
  en: {
    title: 'Dashboard',
    revenue: 'Revenue',
    inAll: 'Headline figures',
    debt: 'Client debt',
    expiring: 'Batches expiring soon or expired',
    show: 'Show invoices',
    invoices: 'Invoices behind the revenue',
    all: ['All branches', '180.00', '50.00', '20.00', '250.00'],
    owed: ['30.00', '20.00', '40.00', '−17.00', '73.00'],
    week: 'This week',
  },
} as const satisfies Record<Language, unknown>

const read = (element: HTMLElement) => (element.textContent ?? '').replaceAll('\u00a0', ' ')
const rowsOf = (name: string) =>
  within(screen.getByRole('table', { name }))
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell').map(read))

describe('The dashboard (#114, #115, seam 4)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
  })

  const stub = (me = managerIn('en'), answer: () => Response = () => Response.json(figures)) =>
    stubApi(fetchMock, {
      'GET /api/me': () => Response.json(me),
      [`GET ${practicePath}/dashboard`]: answer,
      [`GET ${practicePath}/dashboard/revenue`]: () => Response.json(entries),
      [`GET ${practicePath}/visits`]: () => Response.json({ day: today, visits: [] }),
    })

  it.each(languages)(
    'in %s: each figure by branch and in all, the debt’s rows coming to its total, the batches, and the invoices behind the revenue; axe finds no violation',
    async (language) => {
      stub(managerIn(language))
      setLanguage(language)
      const user = userEvent.setup()
      renderApp('/dashboard')
      const w = words[language]
      await screen.findByRole('heading', { level: 1, name: w.title })
      const inAll = await screen.findByRole('group', { name: w.inAll })
      expect(read(inAll)).toMatch(/250[.,]00.*200[.,]00.*73[.,]00.*1.254[.,]56/)
      expect(rowsOf(w.revenue).at(-1)).toEqual(w.all)
      expect(rowsOf(w.debt).map((cells) => cells[1])).toEqual(w.owed)
      const [expired, elsewhere] = rowsOf(w.expiring)
      expect(expired?.[3]).toBe('Nərimanov, Şkaf')
      // A product's page is this computer's branch's, so another branch's batch is only named.
      const table = within(screen.getByRole('table', { name: w.expiring }))
      expect(table.getAllByRole('link')).toHaveLength(1)
      expect(elsewhere?.[3]).toBe('Yasamal, Şkaf')
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await user.click(screen.getByRole('button', { name: w.show }))
      const invoices = within(await screen.findByRole('table', { name: w.invoices }))
      expect(invoices.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
        `/visits/${id('91')}`,
        `/sales/${id('d2')}`,
      ])
      expect(rowsOf(w.invoices)[0]?.slice(4)).toEqual(
        ['−25,00', '0,00', '0,00', '−25,00'].map((amount) => (language === 'en' ? amount.replace(',', '.') : amount)),
      )
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )

  it('asks for the period chosen and keeps the last figures meanwhile', async () => {
    let release: (() => void) | undefined
    stub()
    setLanguage('en')
    const user = userEvent.setup()
    renderApp('/dashboard')
    await screen.findByRole('table', { name: 'Revenue' })
    const answers = fetchMock.getMockImplementation() as typeof fetch
    fetchMock.mockImplementation(async (...request) => {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return answers(...request)
    })
    await user.click(screen.getByRole('button', { name: 'This week' }))
    expect(rowsOf('Revenue').at(-1)?.at(-1)).toBe('250.00')
    await waitFor(() => expect(release).toBeDefined())
    const asked = fetchMock.mock.lastCall?.[0]
    const { from, to } = periodOf('week', today)
    expect(asked instanceof Request ? asked.url : String(asked)).toContain(`dashboard?from=${from}&to=${to}`)
    release?.()
    expect(screen.getByRole('button', { name: 'This week' })).toHaveAttribute('aria-pressed', 'true')
    // Until its own are here, the figures stand under the day they are of.
    expect(read(screen.getByRole('group', { name: 'Headline figures' }))).toContain(
      formatDate(today).replaceAll('\u00a0', ' '),
    )
  })

  it('the period and the open invoices are in the address, so Back finds them, and opening the list reads the figures again', async () => {
    const asked = stub()
    setLanguage('en')
    const user = userEvent.setup()
    renderApp('/dashboard?period=month&invoices=true')
    await screen.findByRole('table', { name: 'Invoices behind the revenue' })
    expect(screen.getByRole('button', { name: 'This month' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Hide invoices' }))
    await waitFor(() => expect(screen.queryByRole('table', { name: 'Invoices behind the revenue' })).toBeNull())
    const read = () => asked.filter(({ path }) => path.endsWith('/dashboard')).length
    const before = read()
    await user.click(screen.getByRole('button', { name: 'Show invoices' }))
    await screen.findByRole('table', { name: 'Invoices behind the revenue' })
    expect(read()).toBe(before + 1)
  })

  it('a clinic with one branch has no row for all of them, and no list of batches without a cost when each has one', async () => {
    const [only] = figures.branches
    const one: Dashboard = {
      ...figures,
      branches: only ? [only] : [],
      debt: { totalMinor: 3000, clients: 1, openingMinor: 0, heldMinor: 0 },
      expiring: { count: 0, batches: [] },
      uncosted: { count: 0, batches: [] },
    }
    stub(meOf({ language: 'en', practice: { ...base.practice, roles: ['manager'] } }), () => Response.json(one))
    setLanguage('en')
    renderApp('/dashboard')
    await screen.findByRole('table', { name: 'Revenue' })
    expect(rowsOf('Revenue')).toEqual([['Nərimanov', '100.00', '50.00', '0.00', '150.00']])
    expect(rowsOf('Client debt')).toEqual([['Unpaid invoices: Nərimanov', '30.00']])
    expect(screen.getByText('Clients who owe: 1')).toBeInTheDocument()
    expect(screen.getByText('No batch expires soon')).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: 'Batches with no known cost' })).toBeNull()
  })

  it('a failure is said, never zeros; Try again asks again', async () => {
    let failing = true
    stub(managerIn('en'), () => (failing ? new Response(null, { status: 500 }) : Response.json(figures)))
    setLanguage('en')
    const user = userEvent.setup()
    renderApp('/dashboard')
    const again = await screen.findByRole('button', { name: 'Try again' }, { timeout: 10_000 })
    expect(screen.queryByRole('table')).toBeNull()
    failing = false
    await user.click(again)
    expect(await screen.findByRole('table', { name: 'Revenue' })).toBeInTheDocument()
  }, 15_000)

  it('is offered to a manager alone; anybody else is sent home', async () => {
    stub(meOf({ language: 'en', practice: { ...base.practice, roles: ['receptionist'] } }))
    setLanguage('en')
    renderApp('/dashboard')
    expect(await screen.findByRole('heading', { level: 1, name: 'Today' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Dashboard' })).toBeNull()
  })

  it('the periods: a week from its Monday, a month from its first, both to their end', () => {
    expect(periodOf('today', '2026-12-27')).toEqual({ from: '2026-12-27', to: '2026-12-27' })
    expect(periodOf('yesterday', '2026-03-01')).toEqual({ from: '2026-02-28', to: '2026-02-28' })
    expect(periodOf('week', '2026-12-27')).toEqual({ from: '2026-12-21', to: '2026-12-27' })
    expect(periodOf('week', '2026-12-29')).toEqual({ from: '2026-12-28', to: '2027-01-03' })
    expect(periodOf('month', '2026-12-27')).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect(periodOf('month', '2028-02-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' })
  })
})
