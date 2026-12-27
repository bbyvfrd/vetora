import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Products, Stock, StockPlaces } from '@vetora/contracts'
import { dismissToast } from '@vetora/ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { type Answer, axeOptions, meOf, renderApp, stubApi, violationsOf } from '../test-support'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const base = `/api/p/${meOf().practice.id}`
const idOf = (last: string) => `019a3f00-0000-7000-8000-0000000009${last}`
const [amoxicillin, ketamine, cabinet, fridge, elsewhere] = ['a1', 'a2', 'c1', 'c2', 'c3'].map(idOf) as [
  string,
  string,
  string,
  string,
  string,
]

const products: Products = {
  products: [
    {
      id: amoxicillin,
      names: { az: 'Amoksisillin', ru: 'Амоксициллин', en: 'Amoxicillin' },
      kind: 'drug',
      stockUnit: 'tablet',
      packSize: 20,
      strength: '250 mg',
      isControlled: false,
    },
    {
      id: ketamine,
      names: { az: 'Ketamin', ru: 'Кетамин', en: 'Ketamine' },
      kind: 'drug',
      stockUnit: 'ampoule',
      packSize: null,
      strength: null,
      isControlled: true,
    },
  ],
}
const here = { id: idOf('b1'), name: 'Nərimanov' }
const places: StockPlaces = {
  places: [
    { id: cabinet, name: 'Dərman şkafı', location: here, here: true, kind: 'store' as const, openCountId: null },
    { id: fridge, name: 'Soyuducu', location: here, here: true, kind: 'store' as const, openCountId: null },
    {
      id: elsewhere,
      name: 'Xətai anbarı',
      location: { id: idOf('b2'), name: 'Xətai' },
      here: false,
      kind: 'store' as const,
      openCountId: null,
    },
  ],
}
const none: Stock = { today: '2026-12-27', products: [] }

const words = {
  az: {
    title: 'Mədaxil',
    supplier: 'Təchizatçı',
    number: 'Sənədin nömrəsi',
    place: 'Saxlama yeri',
    add: 'Məhsul əlavə et',
    names: ['Amoksisillin 250 mg', 'Ketamin'],
    batch: 'Seriya nömrəsi',
    expiry: 'Son istifadə tarixi',
    quantity: 'Miqdar',
    pack: 'Bir qabda: 20 tablet',
    cost: 'Dəyəri, AZN',
    receive: 'Mədaxil et',
    done: 'Mədaxil qeydə alındı',
  },
  ru: {
    title: 'Приход',
    supplier: 'Поставщик',
    number: 'Номер документа',
    place: 'Место хранения',
    add: 'Добавить товар',
    names: ['Амоксициллин 250 mg', 'Кетамин'],
    batch: 'Номер серии',
    expiry: 'Срок годности',
    quantity: 'Количество',
    pack: 'В упаковке: 20 таблеток',
    cost: 'Стоимость, AZN',
    receive: 'Оформить приход',
    done: 'Приход оформлен',
  },
  en: {
    title: 'Receiving stock',
    supplier: 'Supplier',
    number: 'Document number',
    place: 'Stock location',
    add: 'Add a product',
    names: ['Amoxicillin 250 mg', 'Ketamine'],
    batch: 'Batch number',
    expiry: 'Expiry date',
    quantity: 'Quantity',
    pack: 'In a pack: 20 tablets',
    cost: 'Cost, AZN',
    receive: 'Receive stock',
    done: 'Stock received',
  },
} as const
type Language = keyof typeof words
type Words = (typeof words)[Language]
type User = ReturnType<typeof userEvent.setup>

const refusalOf = (path: (string | number)[], code: string) =>
  Response.json({ title: 'Refused', status: 409, errors: [{ path, code, message: 'Refused' }] }, { status: 409 })

/** Taking a delivery in (#70; spec #68, stories 6 to 8), seam 3. */
describe('the receiving page (#70, seam 3)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-27T06:00:00.000Z') })
    fetchMock.mockClear()
    dismissToast()
  })
  afterEach(() => vi.useRealTimers())

  async function opened(language: Language, received: () => Answer | Promise<Answer>) {
    setLanguage(language)
    const asked = stubApi(fetchMock, {
      'GET /api/me': () => Response.json(meOf({ language, practice: { ...meOf().practice, roles: ['assistant'] } })),
      [`GET ${base}/products`]: () => Response.json(products),
      [`GET ${base}/stock`]: () => Response.json(none),
      [`GET ${base}/stock/places`]: () => Response.json(places),
      [`PUT ${base}/stock/receipts/*`]: received,
    })
    const app = renderApp('/stock/receive')
    const w: Words = words[language]
    await screen.findByLabelText(w.supplier)
    return { w, user: userEvent.setup(), sent: () => asked.filter(({ method }) => method === 'PUT'), ...app }
  }

  /** Find a product by keyboard alone: its section opens with the focus in its batch number. */
  async function add(user: User, w: Words, name: string) {
    const search = screen.getByRole('combobox', { name: w.add })
    await user.click(search)
    await user.type(search, name.slice(0, 5))
    await user.keyboard('{ArrowDown}{Enter}')
    const line = (await screen.findAllByRole('region', { name })).at(-1) as HTMLElement
    expect(within(line).getByLabelText(w.batch, { exact: false })).toHaveFocus()
    return line
  }
  async function fill(user: User, w: Words, line: HTMLElement, [batch, expiry, quantity, cost]: string[]) {
    await user.keyboard(batch ?? '')
    await user.type(within(line).getByLabelText(w.expiry, { exact: false }), expiry ?? '')
    await user.type(within(line).getByLabelText(w.quantity, { exact: false }), quantity ?? '')
    if (cost) await user.type(within(line).getByLabelText(w.cost), cost)
  }

  it.each(['az', 'ru', 'en'] as const)(
    '%s: takes in two batches at a place of the branch with the supplier’s document',
    async (language) => {
      const { w, user, sent, router } = await opened(language, () => Response.json({ id: idOf('d1'), lines: 2 }))
      expect(screen.getByRole('heading', { level: 1, name: w.title })).toBeInTheDocument()
      // Another branch's place is not offered.
      expect(within(screen.getByLabelText(w.place)).getAllByRole('option')).toHaveLength(2)
      await user.type(screen.getByLabelText(w.supplier), 'Vetfarm')
      await user.type(screen.getByLabelText(w.number), '118')
      await user.selectOptions(screen.getByLabelText(w.place), fridge)

      const first = await add(user, w, w.names[0])
      expect(first.textContent?.replaceAll('\u00a0', ' ')).toContain(w.pack)
      await fill(user, w, first, ['A-118', '31.05.2028', '40', '12,50'])
      const second = await add(user, w, w.names[1])
      await fill(user, w, second, ['K-7', '27.12.2026', '10'])
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await user.click(screen.getByRole('button', { name: w.receive }))
      expect(await screen.findByText(w.done)).toBeInTheDocument()
      expect(router.state.location.pathname).toBe('/stock')
      expect(sent().map(({ body }) => body)).toEqual([
        {
          placeId: fridge,
          supplier: 'Vetfarm',
          documentNumber: '118',
          lines: [
            {
              productId: amoxicillin,
              batchNumber: 'A-118',
              expiryOn: '2028-05-31',
              quantity: 40,
              costTotalMinor: 1250,
            },
            { productId: ketamine, batchNumber: 'K-7', expiryOn: '2026-12-27', quantity: 10, costTotalMinor: null },
          ],
        },
      ])
    },
  )

  it('says what is missing or wrong under each field, and sends nothing until it is right', async () => {
    const { w, user, sent } = await opened('en', () => Response.json({ id: idOf('d1'), lines: 1 }))
    const receive = screen.getByRole('button', { name: w.receive })
    await user.type(screen.getByLabelText(w.number), '118')
    await user.click(receive)
    expect(await screen.findByText('Add at least one product')).toBeInTheDocument()
    expect(screen.getByText('Enter the supplier of this document')).toBeInTheDocument()
    expect(screen.getByLabelText(w.supplier)).toHaveFocus()

    const line = await add(user, w, w.names[0])
    await user.click(receive)
    expect(await within(line).findByText('Enter the batch number from the pack')).toBeInTheDocument()
    expect(within(line).getByText('Enter the quantity, such as 14')).toBeInTheDocument()

    const expiry = within(line).getByLabelText(w.expiry, { exact: false })
    await user.type(expiry, '31.05.2028')
    await user.tab()
    // No day of the calendar: the good one typed before is not sent in its place.
    await user.clear(expiry)
    await user.type(expiry, '31.02.2028')
    await user.type(within(line).getByLabelText(w.batch, { exact: false }), 'A-1')
    await user.type(within(line).getByLabelText(w.quantity, { exact: false }), '5')
    await user.type(within(line).getByLabelText(w.cost), 'ten')
    await user.type(screen.getByLabelText(w.supplier), 'Vetfarm')
    await user.click(receive)
    expect(await within(line).findByText('Enter a date as', { exact: false })).toBeInTheDocument()
    expect(within(line).getByText('Enter the amount in manat, such as 25.50')).toBeInTheDocument()
    expect(expiry).toHaveFocus()

    await user.clear(expiry)
    await user.type(expiry, '26.12.2026')
    await user.click(receive)
    expect(await within(line).findByText('This date has passed', { exact: false })).toBeInTheDocument()
    expect(sent()).toEqual([])
  })

  it.each([
    [['lines', 0, 'expiryOn'], 'expiry_differs', 'This batch is in stock with another expiry date. Check the pack'],
    [['lines', 0, 'productId'], 'unknown_product', 'This product is no longer in use. Remove it'],
    [['lines', 0, 'batchNumber'], 'quarantined', 'This batch is set aside and cannot be topped up'],
    [['documentNumber'], 'already_received', "This supplier's document was already received"],
    [['placeId'], 'no_place', 'Choose a stock location that is in use'],
  ])('refused for %j, it says why there and keeps what was typed', async (path, code, message) => {
    const { w, user, router } = await opened('en', () => refusalOf(path, code))
    const line = await add(user, w, w.names[0])
    await fill(user, w, line, ['A-1', '31.05.2028', '5'])
    await user.click(screen.getByRole('button', { name: w.receive }))
    const about = path[0] === 'lines' ? within(line) : screen
    expect(await about.findByText(message)).toBeInTheDocument()
    expect(within(line).getByLabelText(w.batch, { exact: false })).toHaveValue('A-1')
    expect(router.state.location.pathname).toBe('/stock/receive')
  })

  it('sends the same delivery again after an answer was lost, and says when an earlier try was saved', async () => {
    let answer: () => Answer = () => 'offline'
    const { w, user, sent } = await opened('en', () => answer())
    const line = await add(user, w, w.names[0])
    await fill(user, w, line, ['A-1', '31.05.2028', '5'])
    const receive = screen.getByRole('button', { name: w.receive })
    await user.click(receive)
    expect(await screen.findByText('The changes could not be saved')).toBeInTheDocument()
    expect(within(line).getByLabelText(w.batch, { exact: false })).toHaveValue('A-1')
    expect(receive).toHaveFocus()

    answer = () => refusalOf([], 'taken')
    await user.type(within(line).getByLabelText(w.quantity, { exact: false }), '0')
    await user.click(receive)
    expect(await screen.findByText('This delivery is already received')).toBeInTheDocument()
    const [first, second] = sent()
    expect(second?.path).toBe(first?.path)
  })

  it('is filled in and sent by keyboard alone; the product’s second batch is told from the first', async () => {
    const { w, user, sent } = await opened('en', () => refusalOf(['lines', 1, 'expiryOn'], 'expiry_differs'))
    const typeIn = async (text: string) => {
      await user.keyboard(text)
      await user.tab()
    }
    const field = screen.getByLabelText(w.supplier)
    while (document.activeElement !== field) await user.tab()
    await typeIn('Vetfarm')
    await typeIn('118')
    await user.tab()
    for (const batch of ['A-1', 'A-2']) {
      const search = screen.getByRole('combobox', { name: w.add })
      while (document.activeElement !== search) await user.tab()
      await user.keyboard('amo{ArrowDown}{Enter}')
      await typeIn(batch)
      await typeIn('31.05.2028')
      // Past the calendar's button.
      await user.tab()
      await typeIn('20000')
    }
    const receive = screen.getByRole('button', { name: w.receive })
    while (document.activeElement !== receive) await user.tab()
    await user.keyboard('{Enter}')
    const second = screen.getByRole('region', { name: `${w.names[0]} · 2` })
    await within(second).findByText('This batch is in stock with another expiry date. Check the pack')
    expect(within(second).getByLabelText(w.expiry, { exact: false })).toHaveFocus()
    expect(sent()[0]?.body).toMatchObject({
      lines: [
        { batchNumber: 'A-1', quantity: 20_000 },
        { batchNumber: 'A-2', quantity: 20_000 },
      ],
    })
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  })

  it('a product taken off the delivery gives the focus back to the search', async () => {
    const { w, user } = await opened('en', () => Response.json({ id: idOf('d1'), lines: 1 }))
    await add(user, w, w.names[0])
    await add(user, w, w.names[1])
    await user.click(screen.getByRole('button', { name: `Remove: ${w.names[0]}` }))
    await waitFor(() => expect(screen.queryByRole('region', { name: w.names[0] })).toBeNull())
    expect(screen.getByRole('region', { name: w.names[1] })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: w.add })).toHaveFocus()
  })
})
