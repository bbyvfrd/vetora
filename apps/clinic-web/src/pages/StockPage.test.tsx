import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ProductStock, Stock } from '@vetora/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { type Answer, axeOptions, meOf, renderApp, stubApi, violationsOf } from '../test-support'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const stockPath = `/api/p/${meOf().practice.id}/stock`
const idOf = (last: string) => `019a3f00-0000-7000-8000-0000000008${last}`

const productOf = (last: string, az: string, ru: string, en: string, minimum: number | null) => ({
  id: idOf(last),
  names: { az, ru, en },
  kind: 'drug' as const,
  strength: null,
  unit: 'tablet' as const,
  isControlled: false,
  minimum,
  active: true,
})
const amoxicillin = { ...productOf('a1', 'Amoksisillin', 'Амоксициллин', 'Amoxicillin', 20), strength: '250 mg' }

/** Counted on 27 December: one low with a batch near its last day, one plentiful, one out, one with an expired batch. */
const stock: Stock = {
  today: '2026-12-27',
  products: [
    { ...amoxicillin, onHand: { usable: 12, expired: 0, nearestExpiry: '2027-01-17' } },
    {
      ...productOf('a2', 'Şəkər həbi', 'Сахарные таблетки', 'Sugar tablets', 5),
      onHand: { usable: 300, expired: 0, nearestExpiry: '2028-06-30' },
    },
    {
      ...productOf('a3', 'Meloksikam', 'Мелоксикам', 'Meloxicam', null),
      onHand: { usable: 0, expired: 0, nearestExpiry: null },
    },
    {
      ...productOf('a4', 'Zinkli həb', 'Таблетки с цинком', 'Zinc tablets', null),
      onHand: { usable: 3, expired: 4, nearestExpiry: '2028-01-31' },
    },
  ],
}

const leyla = { id: meOf().id, displayName: 'Leyla Həsənova' }
const old = { number: 'A-118', expiryOn: '2027-01-17' }
const store = 'Anbar otağı'
const amoxicillinStock: ProductStock = {
  today: stock.today,
  product: amoxicillin,
  onHand: { usable: 12, expired: 0, nearestExpiry: '2027-01-17' },
  batches: [
    { ...old, id: idOf('b1'), onHand: 12, place: { id: idOf('c1'), name: store }, quarantined: false },
    {
      number: 'A-204',
      expiryOn: '2028-05-31',
      id: idOf('b2'),
      onHand: 40,
      place: { id: idOf('c1'), name: store },
      quarantined: true,
    },
  ],
  movements: [
    {
      id: idOf('d3'),
      kind: 'write_off',
      occurredAt: '2026-12-26T20:30:00.000Z',
      quantity: -1,
      batch: old,
      place: store,
      by: leyla,
      reason: 'Qab sınıb',
      delivery: null,
    },
    {
      id: idOf('d1'),
      kind: 'receipt',
      occurredAt: '2026-12-02T06:00:00.000Z',
      quantity: 13,
      batch: old,
      place: store,
      by: null,
      reason: null,
      delivery: { supplier: 'Vetfarm', documentNumber: '118' },
    },
  ],
  more: false,
}

const words = {
  az: {
    title: 'Anbar',
    columns: ['Məhsul', 'Qalıq', 'Minimum qalıq', 'Ən yaxın son istifadə tarixi', 'Vəziyyət'],
    low: ['Amoksisillin 250 mg', '12 tablet', '20 tablet', '17.01.2027', 'Az qalıb', 'İstifadə müddəti bitir'],
    out: ['Meloksikam', '0 tablet', 'Bitib'],
    expired: ['Zinkli həb', '3 tablet', 'İstifadə müddəti keçib'],
    lowTab: 'Az qalıb1',
    batches: 'Seriyalar',
    movements: 'Əməliyyatlar',
    setAside: 'Ayrılıb',
    written: ['27.12.2026', '00:30', 'Silinmə', 'Seriya: A-118', 'Qab sınıb', '−1', store, 'Leyla Həsənova'],
    received: ['Mədaxil', 'Vetfarm · № 118', '+13'],
    standing: 'Qalıq: 12 tablet · Minimum qalıq: 20 tablet',
  },
  ru: {
    title: 'Склад',
    columns: ['Товар', 'Остаток', 'Минимум', 'Ближайший срок годности', 'Состояние'],
    low: ['Амоксициллин 250 mg', '12 таблеток', '20 таблеток', '17.01.2027', 'Заканчивается', 'Истекает срок'],
    out: ['Мелоксикам', '0 таблеток', 'Нет в наличии'],
    expired: ['Таблетки с цинком', '3 таблетки', 'Просрочено'],
    lowTab: 'Заканчивается1',
    batches: 'Серии',
    movements: 'Операции',
    setAside: 'Отложена',
    written: ['27.12.2026', '00:30', 'Списание', 'Серия: A-118', 'Qab sınıb', '−1', store, 'Leyla Həsənova'],
    received: ['Приход', 'Vetfarm · № 118', '+13'],
    standing: 'Остаток: 12 таблеток · Минимум: 20 таблеток',
  },
  en: {
    title: 'Stock',
    columns: ['Product', 'On hand', 'Minimum', 'Nearest expiry date', 'State'],
    low: ['Amoxicillin 250 mg', '12 tablets', '20 tablets', '17 Jan 2027', 'Low stock', 'Expiring soon'],
    out: ['Meloxicam', '0 tablets', 'Out of stock'],
    expired: ['Zinc tablets', '3 tablets', 'Expired'],
    lowTab: 'Low stock1',
    batches: 'Batches',
    movements: 'Movements',
    setAside: 'Set aside',
    written: ['27 Dec 2026', '00:30', 'Write-off', 'Batch: A-118', 'Qab sınıb', '−1', store, 'Leyla Həsənova'],
    received: ['Stock received', 'Vetfarm · No. 118', '+13'],
    standing: 'On hand: 12 tablets · Minimum: 20 tablets',
  },
} as const
type Language = keyof typeof words

const textOf = (element: HTMLElement | undefined) => element?.textContent?.replaceAll('\u00a0', ' ') ?? ''

/** The stock of a branch and one product's page (#69; spec #68, stories 1 to 5), seam 3. */
describe('the Stock page (#69, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockClear()
  })

  function opened(language: Language, { path = '/stock', roles = ['veterinarian'], list }: Partial<Opened> = {}) {
    setLanguage(language)
    const me = meOf({ language, practice: { ...meOf().practice, roles } })
    stubApi(fetchMock, {
      'GET /api/me': () => Response.json(me),
      [`GET ${stockPath}`]: list ?? (() => Response.json(stock)),
      [`GET ${stockPath}/products/${amoxicillin.id}`]: () => Response.json(amoxicillinStock),
    })
    return { w: words[language], user: userEvent.setup(), ...renderApp(path) }
  }
  type Opened = { path: string; roles: ReturnType<typeof meOf>['practice']['roles']; list: () => Answer }

  /** The products the table shows, by the text of their rows. */
  const shown = () => screen.getAllByRole('row').slice(1).map(textOf)

  it.each(['az', 'ru', 'en'] as const)(
    '%s: lists what can be used with what deserves attention, and a product opens its batches and movements',
    async (language) => {
      const { w, user } = opened(language)
      const table = await screen.findByRole('table')
      expect(screen.getByRole('heading', { level: 1, name: w.title })).toBeInTheDocument()
      expect(within(table).getAllByRole('columnheader').map(textOf)).toEqual(w.columns)
      for (const row of [w.low, w.out, w.expired]) {
        const found = shown().find((text) => text.startsWith(row[0]))
        for (const word of row) expect(found).toContain(word)
      }
      // A product with no minimum is out, never low (spec #68).
      expect(screen.getByRole('tab', { name: w.lowTab })).toBeInTheDocument()
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await user.click(screen.getByRole('row', { name: new RegExp(w.low[0]) }))
      expect(await screen.findByRole('heading', { level: 1, name: w.low[0] })).toBeInTheDocument()
      const [, batch, aside] = within(await screen.findByRole('table', { name: w.batches })).getAllByRole('row')
      expect(textOf(batch)).toContain(w.low[5])
      expect(textOf(aside)).toContain(w.setAside)
      const [, written, received] = within(screen.getByRole('table', { name: w.movements })).getAllByRole('row')
      for (const word of w.written) expect(textOf(written)).toContain(word)
      for (const word of w.received) expect(textOf(received)).toContain(word)
      expect(textOf(screen.getByRole('main'))).toContain(w.standing)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )

  it('shows what runs low or is near its last day under tabs of their own, what is already past it first', async () => {
    const { user } = opened('en')
    await screen.findByRole('table')
    expect(shown().map((row) => row.split(/\d/)[0])).toEqual([
      'Amoxicillin ',
      'Meloxicam',
      'Sugar tablets',
      'Zinc tablets',
    ])
    await user.click(screen.getByRole('tab', { name: 'Low stock1' }))
    expect(shown()).toEqual([expect.stringMatching(/^Amoxicillin/)])
    await user.click(screen.getByRole('tab', { name: 'Expiring soon2' }))
    expect(shown()).toEqual([expect.stringMatching(/^Zinc/), expect.stringMatching(/^Amoxicillin/)])
  })

  it('finds a product by its name in any of the languages, with or without the letters of its own', async () => {
    const { user } = opened('en')
    const search = await screen.findByRole('searchbox', { name: 'Search products' })
    await screen.findByRole('table')
    for (const typed of ['seker', 'САХАР', 'sugar']) {
      await user.clear(search)
      await user.type(search, typed)
      expect(shown()).toEqual([expect.stringMatching(/^Sugar tablets/)])
    }
    await user.type(search, 'x')
    expect(screen.getByText('No results')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear' }))
    expect(shown()).toHaveLength(4)
  })

  it('says that nothing runs low, and that the stock could not be read, with a way to try again', async () => {
    let answer: () => Answer = () => Response.json({ title: 'Broken', status: 500 }, { status: 500 })
    const { user } = opened('en', { list: () => answer() })
    await user.click(await screen.findByRole('tab', { name: 'Low stock' }))
    const again = await screen.findByRole('button', { name: 'Try again' })
    expect(screen.queryByText('Nothing is running low')).toBeNull()
    answer = () => Response.json({ ...stock, products: [] })
    await user.click(again)
    expect(await screen.findByText('Nothing is running low')).toBeInTheDocument()
  })

  it('offers Receive stock to who keeps it, and the page to nobody who may not read the medicines', async () => {
    opened('en', { roles: ['receptionist'] })
    await screen.findByRole('table')
    expect(screen.queryByRole('button', { name: 'Receive stock' })).toBeNull()
    const { router } = opened('en', { roles: ['groomer'] })
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
  })
})
