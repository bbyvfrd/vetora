import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ProductStock, StockCount, StockPlaces } from '@vetora/contracts'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { type Answer, axeOptions, meOf, type Routes, renderApp, stubApi, violationsOf } from '../test-support'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const stockPath = `/api/p/${meOf().practice.id}/stock`
const idOf = (last: string) => `019a3f00-0000-7000-8000-0000000009${last}`
const textOf = (element: HTMLElement | null | undefined) => element?.textContent?.replaceAll('\u00a0', ' ') ?? ''
const leyla = { id: meOf().id, displayName: 'Leyla Həsənova' }
const branch = { id: idOf('b1'), name: 'Nərimanov' }

const store = {
  id: idOf('c1'),
  name: 'Anbar otağı',
  kind: 'store',
  location: branch,
  here: true,
  openCountId: null,
} as const
const fridge = { ...store, id: idOf('c2'), name: 'Soyuducu', kind: 'fridge' } as const
const far = {
  ...store,
  id: idOf('c3'),
  name: 'Kabinet 2',
  kind: 'cabinet',
  location: { id: idOf('b2'), name: 'Xətai' },
  here: false,
} as const

const amoxicillin = {
  id: idOf('a1'),
  names: { az: 'Amoksisillin', ru: 'Амоксициллин', en: 'Amoxicillin' },
  strength: null,
  unit: 'tablet' as const,
}
const lot = { number: 'A-118', expiryOn: '2028-01-31' }
const product: ProductStock = {
  today: '2026-12-27',
  product: { ...amoxicillin, kind: 'drug', isControlled: false, minimum: null, active: true },
  onHand: { usable: 30, expired: 0, nearestExpiry: lot.expiryOn },
  batches: [
    { ...lot, id: idOf('d1'), onHand: 30, place: { id: store.id, name: store.name }, quarantined: false },
    { ...lot, number: 'A-2', id: idOf('d2'), onHand: 4, place: { id: store.id, name: store.name }, quarantined: true },
  ],
  movements: [],
  more: false,
}
const refusal = (...errors: { path: string[]; code: string }[]) =>
  Response.json({ title: 'Refused', status: 409, errors }, { status: 409 })
const saved = () => Response.json({ id: idOf('ff') })

const words = {
  az: {
    move: 'Yerini dəyiş',
    writeOff: 'Anbardan sil',
    quantity: 'Miqdar',
    reason: 'Səbəb',
    to: 'Yeni saxlama yeri',
    moved: 'Yerdəyişmə qeydə alındı',
    writtenOff: 'Silinmə qeydə alındı',
    places: 'Saxlama yerləri',
    add: 'Saxlama yeri əlavə et',
    name: 'Ad',
    save: 'Yadda saxla',
    fridge: 'Soyuducu',
    start: 'İnventarizasiyaya başla',
    title: 'İnventarizasiya: Anbar otağı',
    counted: 'Sayılıb',
    short: 'Çatışmır: 2 tablet',
    finish: 'İnventarizasiyanı bitir',
    differing: 'Fərqi olan seriyalar: 1',
    left: 'Sayılmayan seriyalar: 1',
    finished: 'Bitmə: 27.12.2026, 14:30, Leyla Həsənova · Bir qutu yoxdur',
  },
  ru: {
    move: 'Переместить',
    writeOff: 'Списать',
    quantity: 'Количество',
    reason: 'Причина',
    to: 'Новое место хранения',
    moved: 'Перемещение записано',
    writtenOff: 'Списание записано',
    places: 'Места хранения',
    add: 'Добавить место хранения',
    name: 'Название',
    save: 'Сохранить',
    fridge: 'Холодильник',
    start: 'Начать инвентаризацию',
    title: 'Инвентаризация: Anbar otağı',
    counted: 'Фактически',
    short: 'Недостача: 2 таблетки',
    finish: 'Завершить инвентаризацию',
    differing: 'Серии с расхождением: 1',
    left: 'Непосчитанные серии: 1',
    finished: 'Завершение: 27.12.2026, 14:30, Leyla Həsənova · Bir qutu yoxdur',
  },
  en: {
    move: 'Move',
    writeOff: 'Write off',
    quantity: 'Quantity',
    reason: 'Reason',
    to: 'New stock location',
    moved: 'Stock moved',
    writtenOff: 'Stock written off',
    places: 'Stock locations',
    add: 'Add a stock location',
    name: 'Name',
    save: 'Save',
    fridge: 'Fridge',
    start: 'Start a stock take',
    title: 'Stock take: Anbar otağı',
    counted: 'Counted',
    short: 'Short by 2 tablets',
    finish: 'Finish the stock take',
    differing: 'Batches with a difference: 1',
    left: 'Batches not counted: 1',
    finished: 'Finished: 27 Dec 2026, 14:30, Leyla Həsənova · Bir qutu yoxdur',
  },
} as const
type Language = keyof typeof words
const languages = ['az', 'ru', 'en'] as const

describe('moving, writing off and counting stock (#71, #72, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockClear()
    dismissToast()
  })

  type Opened = { roles?: ReturnType<typeof meOf>['practice']['roles']; routes?: Routes }
  function opened(language: Language, path: string, { roles = ['assistant'], routes = {} }: Opened = {}) {
    setLanguage(language)
    const me = meOf({ language, practice: { ...meOf().practice, roles } })
    const asked = stubApi(fetchMock, {
      'GET /api/me': () => Response.json(me),
      [`GET ${stockPath}/products/${amoxicillin.id}`]: () => Response.json(product),
      [`GET ${stockPath}/places`]: () => Response.json({ places: [store, fridge, far] } satisfies StockPlaces),
      ...routes,
    })
    /** What was changed, the ids the page made left out. */
    const changes = () => asked.filter(({ method }) => method !== 'GET')
    return { w: words[language], user: userEvent.setup(), changes, ...renderApp(path) }
  }
  const accessible = async () => expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  const productPath = `/stock/${amoxicillin.id}`
  const lotPath = `${stockPath}/lots/${idOf('d1')}`

  describe('a batch (#71)', () => {
    it.each(languages)('%s: part of it is moved to another place, and part written off with why', async (language) => {
      const { w, user, changes } = opened(language, productPath, { routes: { [`PUT ${lotPath}/*`]: saved } })
      await user.click(await screen.findByRole('button', { name: `${w.move}: A-118, Anbar otağı` }))
      const move = screen.getByRole('dialog', { name: new RegExp(`^${w.move}: .*A-118$`) })
      await user.type(within(move).getByLabelText(new RegExp(`^${w.quantity}`)), '20')
      const place = within(move).getByLabelText(new RegExp(`^${w.to}`))
      // Where it is already is not offered; another branch's place says whose it is.
      await waitFor(() =>
        expect(within(place).getAllByRole('option').slice(1).map(textOf)).toEqual(['Soyuducu', 'Xətai · Kabinet 2']),
      )
      await user.selectOptions(place, 'Soyuducu')
      await accessible()
      await user.click(within(move).getByRole('button', { name: w.move }))
      expect(await screen.findByText(w.moved)).toBeInTheDocument()
      expect(screen.queryByRole('dialog')).toBeNull()

      await user.click(screen.getByRole('button', { name: `${w.writeOff}: A-118, Anbar otağı` }))
      const off = screen.getByRole('dialog')
      await user.type(within(off).getByLabelText(new RegExp(`^${w.quantity}`)), language === 'en' ? '1.5' : '1,5')
      await user.type(within(off).getByLabelText(new RegExp(`^${w.reason}`)), 'Sınıb')
      await accessible()
      await user.click(within(off).getByRole('button', { name: w.writeOff }))
      expect(await screen.findByText(w.writtenOff)).toBeInTheDocument()
      expect(changes()).toEqual([
        {
          method: 'PUT',
          path: expect.stringMatching(new RegExp(`^${lotPath}/transfers/`)),
          body: { quantity: 20, placeId: fridge.id },
        },
        {
          method: 'PUT',
          path: expect.stringMatching(new RegExp(`^${lotPath}/write-offs/`)),
          body: { quantity: 1.5, reason: 'Sınıb' },
        },
      ])
    })

    it('is measured against what it holds now, and is sent again under the same id when its answer was lost', async () => {
      let now = product
      const answers: Answer[] = [refusal({ path: ['quantity'], code: 'more_than_on_hand' }), 'offline', saved()]
      const { user, changes } = opened('en', productPath, {
        routes: {
          [`GET ${stockPath}/products/${amoxicillin.id}`]: () => Response.json(now),
          [`PUT ${lotPath}/*`]: () => answers.shift() ?? 'offline',
        },
      })
      await user.click(await screen.findByRole('button', { name: 'Write off: A-118, Anbar otağı' }))
      const dialog = within(screen.getByRole('dialog'))
      const quantity = dialog.getByLabelText(/^Quantity/)
      const send = () => user.click(dialog.getByRole('button', { name: 'Write off' }))
      await send()
      expect(textOf(quantity.closest('.vt-field') as HTMLElement)).toContain('Enter the quantity')
      expect(dialog.getByText('Enter the reason')).toBeInTheDocument()
      await user.type(dialog.getByLabelText(/^Reason/), 'Broken')
      await user.type(quantity, '31')
      await send()
      expect(quantity).toHaveAccessibleDescription(/no more than the batch holds: 30/)
      expect(changes()).toEqual([])

      await user.clear(quantity)
      await user.type(quantity, '10')
      const [batch, aside] = product.batches
      if (!batch || !aside) throw new Error('the product has two batches')
      now = { ...product, batches: [{ ...batch, onHand: 8 }, aside] }
      await send()
      await waitFor(() => expect(quantity).toHaveAccessibleDescription(/no more than the batch holds: 8/))
      expect(quantity).toHaveFocus()

      await user.clear(quantity)
      await user.type(quantity, '8')
      await send()
      expect(await dialog.findByText('The changes could not be saved')).toBeInTheDocument()
      await send()
      expect(await screen.findByText('Stock written off')).toBeInTheDocument()
      expect(new Set(changes().map(({ path }) => path)).size).toBe(1)
    })

    it('says which place cannot take it and why, and that an earlier try was saved', async () => {
      const answers = [
        refusal({ path: ['placeId'], code: 'expiry_differs' }),
        refusal({ path: ['placeId'], code: 'no_place' }),
        refusal({ path: [], code: 'taken' }),
      ]
      const { user } = opened('en', productPath, {
        routes: { [`PUT ${lotPath}/*`]: () => answers.shift() ?? 'offline' },
      })
      await user.click(await screen.findByRole('button', { name: 'Move: A-118, Anbar otağı' }))
      const dialog = within(screen.getByRole('dialog'))
      await user.type(dialog.getByLabelText(/^Quantity/), '1')
      const place = dialog.getByLabelText(/^New stock location/)
      await within(place).findByRole('option', { name: 'Soyuducu' })
      const send = () => user.click(dialog.getByRole('button', { name: 'Move' }))
      await send()
      expect(place).toHaveAccessibleDescription(/Choose a stock location/)
      await user.selectOptions(place, 'Soyuducu')
      await send()
      await waitFor(() => expect(place).toHaveAccessibleDescription(/another expiry date/))
      await user.selectOptions(place, 'Xətai · Kabinet 2')
      await send()
      await waitFor(() => expect(place).toHaveAccessibleDescription(/that is in use/))
      await user.selectOptions(place, 'Soyuducu')
      await send()
      expect(await dialog.findByText('The earlier try was saved')).toBeInTheDocument()
      expect(dialog.getByRole('button', { name: 'Move' })).toBeDisabled()
    })

    it('set aside, it is only written off; a receptionist does neither; with one place there is nowhere to move it', async () => {
      const { user } = opened('en', productPath, {
        routes: { [`GET ${stockPath}/places`]: () => Response.json({ places: [store] }) },
      })
      await screen.findByRole('button', { name: 'Write off: A-2, Anbar otağı' })
      expect(screen.queryByRole('button', { name: 'Move: A-2, Anbar otağı' })).toBeNull()
      await user.click(screen.getByRole('button', { name: 'Move: A-118, Anbar otağı' }))
      const dialog = within(screen.getByRole('dialog'))
      expect(await dialog.findByText('There is no other stock location')).toBeInTheDocument()
      expect(dialog.getByRole('button', { name: 'Move' })).toBeDisabled()
    })

    it('a place cannot have the name of another at the branch', async () => {
      const { user } = opened('en', '/stock/places', {
        routes: { [`PUT ${stockPath}/places/*`]: () => refusal({ path: ['name'], code: 'name_taken' }) },
      })
      await user.click(await screen.findByRole('button', { name: 'Edit: Soyuducu' }))
      const name = within(screen.getByRole('dialog')).getByLabelText(/^Name/)
      await user.clear(name)
      await user.type(name, 'Anbar otağı{Enter}')
      await waitFor(() => expect(name).toHaveAccessibleDescription(/has a stock location with this name/))
      expect(name).toHaveFocus()
    })

    it('a receptionist reads the batches and changes none, and has no page of the places', async () => {
      const { router } = opened('en', productPath, { roles: ['receptionist'] })
      await screen.findByRole('table', { name: 'Batches' })
      expect(screen.queryByRole('button', { name: /^(Move|Write off)/ })).toBeNull()
      await router.navigate({ to: '/stock/places' })
      await waitFor(() => expect(router.state.location.pathname).toBe('/stock'))
    })
  })

  const countId = idOf('e1')
  const countPath = `${stockPath}/counts/${countId}`
  const line = (last: string, number: string, onHand: number): StockCount['lines'][number] => ({
    lotId: idOf(last),
    product: amoxicillin,
    batch: { number, expiryOn: `2028-0${last.slice(1)}-28` },
    quarantined: false,
    onHand,
    expected: null,
    counted: null,
  })

  /** An API that keeps one count: what is saved of a batch, against what it holds then. */
  function countedApi(count: Partial<StockCount> = {}) {
    let state: StockCount = {
      id: countId,
      place: { id: store.id, name: store.name },
      openedBy: leyla,
      openedAt: '2026-12-27T06:00:00.000Z',
      closed: null,
      lines: [line('d1', 'A-118', 12), line('d2', 'A-2', 4)],
      ...count,
    }
    const change = (lotId: string, more: Partial<StockCount['lines'][number]>) => {
      state = { ...state, lines: state.lines.map((row) => (row.lotId === lotId ? { ...row, ...more } : row)) }
    }
    const routes: Routes = { [`GET ${countPath}`]: () => Response.json(state) }
    for (const { lotId } of state.lines) {
      routes[`PUT ${countPath}/lines/${lotId}`] = (body) => {
        const { counted } = body as { counted: number | null }
        const onHand = state.lines.find((row) => row.lotId === lotId)?.onHand ?? 0
        change(lotId, { counted, expected: counted === null ? null : onHand })
        return saved()
      }
    }
    routes[`POST ${countPath}/close`] = (body) => {
      const { reason } = body as { reason: string | null }
      state = { ...state, closed: { by: leyla, at: '2026-12-27T10:30:00.000Z', reason } }
      return saved()
    }
    return { routes, change, close: () => routes[`POST ${countPath}/close`]?.({ reason: null }) }
  }
  const fieldOf = (number: string, counted = 'Counted') =>
    screen.findByRole('textbox', { name: `${counted}: Amoxicillin, ${number}` })
  const rowOf = async (number: string) =>
    textOf((await screen.findByText(number, { exact: false, selector: 'td' })).closest('tr'))

  it.each(languages)(
    '%s: a place is added, and counted: the difference is said, then written with one reason (#72)',
    async (language) => {
      const { routes } = countedApi()
      let places: StockPlaces['places'] = [store]
      const { w, user, changes, router } = opened(language, '/stock/places', {
        routes: {
          ...routes,
          [`GET ${stockPath}/places`]: () => Response.json({ places }),
          [`PUT ${stockPath}/places/*`]: () => {
            places = [store, fridge]
            return saved()
          },
          [`PUT ${stockPath}/counts/*`]: () => Response.json({ id: countId }),
        },
      })
      expect(await screen.findByRole('heading', { level: 1, name: w.places })).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: w.add }))
      const dialog = within(screen.getByRole('dialog', { name: w.add }))
      await user.type(dialog.getByLabelText(new RegExp(`^${w.name}`)), 'Soyuducu')
      await user.selectOptions(dialog.getByRole('combobox'), w.fridge)
      await accessible()
      await user.click(dialog.getByRole('button', { name: w.save }))
      expect(await screen.findAllByRole('row')).toHaveLength(3)
      await accessible()

      await user.click(screen.getByRole('button', { name: `${w.start}: Anbar otağı` }))
      expect(await screen.findByRole('heading', { level: 1, name: w.title })).toBeInTheDocument()
      expect(router.state.location.pathname).toBe(`/stock/counts/${countId}`)
      const field = screen.getByRole('textbox', { name: new RegExp(`^${w.counted}: .*A-118$`) })
      await user.type(field, '10{Enter}')
      // Enter goes to the next batch, and the number left behind is saved.
      expect(screen.getByRole('textbox', { name: new RegExp(`^${w.counted}: .*A-2$`) })).toHaveFocus()
      expect(
        await screen.findByText(
          (_, element) => element?.tagName === 'TD' && textOf(element as HTMLElement) === w.short,
        ),
      ).toBeInTheDocument()
      await accessible()

      await user.click(screen.getByRole('button', { name: w.finish }))
      const finish = within(screen.getByRole('dialog', { name: w.finish }))
      expect(finish.getByText(w.differing)).toBeInTheDocument()
      expect(textOf(finish.getByRole('status'))).toContain(w.left)
      await user.type(finish.getByLabelText(new RegExp(`^${w.reason}`)), 'Bir qutu yoxdur')
      await accessible()
      await user.click(finish.getByRole('button', { name: w.finish }))
      await waitFor(() => expect(textOf(screen.getByRole('main'))).toContain(w.finished))
      expect(screen.queryByRole('textbox')).toBeNull()
      expect(changes().slice(1)).toEqual([
        { method: 'PUT', path: expect.stringContaining('/stock/counts/'), body: { placeId: store.id } },
        { method: 'PUT', path: `${countPath}/lines/${idOf('d1')}`, body: { counted: 10 } },
        { method: 'POST', path: `${countPath}/close`, body: { reason: 'Bir qutu yoxdur' } },
      ])
    },
  )

  describe('a count (#72)', () => {
    const path = `/stock/counts/${countId}`

    it('keeps what was counted when it is opened again, and against what was there then', async () => {
      const { routes } = countedApi({
        lines: [{ ...line('d1', 'A-118', 5), expected: 12, counted: 10 }, line('d2', 'A-2', 4)],
      })
      const { user } = opened('en', path, { routes })
      expect(await fieldOf('A-118')).toHaveValue('10')
      expect(await rowOf('A-118')).toContain('12 tablets')
      expect(await rowOf('A-118')).toContain('Short by 2 tablets')
      await user.click(screen.getByRole('tab', { name: 'Not counted1' }))
      expect(screen.getAllByRole('row')).toHaveLength(2)
      await user.click(screen.getByRole('tab', { name: 'With a difference1' }))
      expect(screen.getAllByRole('row')).toHaveLength(2)
      await user.click(screen.getByRole('tab', { name: 'All batches' }))
      await user.type(screen.getByRole('searchbox'), 'A-2')
      expect(screen.getAllByRole('row')).toHaveLength(2)
    })

    it('counts a batch again when the same number is typed over itself, and leaves alone one that is only passed or let go', async () => {
      const { routes, change } = countedApi()
      const { user, changes } = opened('en', path, { routes })
      const field = await fieldOf('A-118')
      await user.type(field, '9{Enter}')
      await screen.findByRole('tab', { name: 'With a difference1' })
      change(idOf('d1'), { onHand: 9 })
      // Passed through with Enter, or typed by mistake and let go, it stands as it was counted.
      await user.click(field)
      await user.keyboard('{Enter}')
      await user.type(field, '5{Escape}')
      expect(field).toHaveValue('9')
      await user.tab()
      expect(changes()).toHaveLength(1)
      await user.tripleClick(field)
      await user.keyboard('9{Enter}')
      await waitFor(async () => expect(await rowOf('A-118')).toContain('No difference'))
      await user.clear(field)
      await user.tab()
      await screen.findByRole('tab', { name: 'Not counted2' })
      expect(changes().map(({ body }) => (body as { counted: number | null }).counted)).toEqual([9, 9, null])
    })

    it('says what cannot be a number, sends nothing for it, and keeps what could not be saved', async () => {
      const { routes } = countedApi()
      const put = `PUT ${countPath}/lines/${idOf('d1')}`
      const online = routes[put] as Routes[string]
      let isOnline = false
      const { user, changes } = opened('en', path, {
        routes: { ...routes, [put]: (body) => (isOnline ? online(body) : 'offline') },
      })
      const field = await fieldOf('A-118')
      await user.type(field, '-1')
      await user.tab()
      expect(field).toHaveAccessibleDescription(/or 0 if there is none/)
      expect(changes()).toEqual([])
      await user.clear(field)
      await user.type(field, '0{Enter}')
      await waitFor(() => expect(field).toHaveAccessibleDescription(/Not saved/))
      expect(field).toHaveValue('0')

      await user.click(screen.getByRole('button', { name: 'Finish the stock take' }))
      const dialog = within(screen.getByRole('dialog'))
      expect(dialog.getByText('Some numbers are not saved')).toBeInTheDocument()
      expect(dialog.queryByRole('button', { name: 'Finish the stock take' })).toBeNull()
      await user.click(dialog.getAllByRole('button', { name: 'Close' })[0] as HTMLElement)
      isOnline = true
      await user.type(field, '{Enter}')
      await waitFor(async () => expect(await rowOf('A-118')).toContain('Short by 12 tablets'))
    })

    it('cannot finish without a reason for its differences; the batches it names are counted again', async () => {
      const { routes } = countedApi({ lines: [{ ...line('d1', 'A-118', 1), expected: 12, counted: 10 }] })
      const { user, changes } = opened('en', path, {
        routes: {
          ...routes,
          [`POST ${countPath}/close`]: () => refusal({ path: ['lines', idOf('d1')], code: 'count_again' }),
        },
      })
      await user.click(await screen.findByRole('button', { name: 'Finish the stock take' }))
      const dialog = within(screen.getByRole('dialog'))
      expect(dialog.queryByText(/not counted/)).toBeNull()
      const finish = () => user.click(dialog.getByRole('button', { name: 'Finish the stock take' }))
      await finish()
      expect(dialog.getByLabelText(/^Reason/)).toHaveFocus()
      expect(dialog.getByText('Enter the reason')).toBeInTheDocument()
      expect(changes()).toEqual([])
      await user.type(dialog.getByLabelText(/^Reason/), 'Lost')
      await finish()
      expect(await screen.findByText('Some batches need counting again')).toBeInTheDocument()
      const field = await fieldOf('A-118')
      expect(field).toHaveAccessibleDescription(/Count it again/)
      await accessible()
      await user.clear(field)
      await user.type(field, '1{Enter}')
      await waitFor(() => expect(screen.queryByText('Some batches need counting again')).toBeNull())
      expect(await rowOf('A-118')).toContain('No difference')
    })

    it('that a colleague finished meanwhile is shown as finished, and what was typed since said to be lost', async () => {
      const { routes, close } = countedApi()
      const { user } = opened('en', path, {
        routes: {
          ...routes,
          [`PUT ${countPath}/lines/${idOf('d1')}`]: () => refusal({ path: [], code: 'closed' }),
        },
      })
      const field = await fieldOf('A-118')
      close()
      await user.type(field, '3{Enter}')
      await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
      expect(textOf(screen.getByRole('main'))).toContain('Finished: 27 Dec 2026')
      expect(screen.getByText('A colleague has already finished the stock take')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Finish the stock take' })).toBeNull()
    })

    it('says that a colleague finished it while the reason was typed, and has nothing left to send', async () => {
      const other = { id: idOf('f1'), displayName: 'Rəşad Əliyev' }
      const counted = { ...line('d1', 'A-118', 12), expected: 12, counted: 10 }
      const { routes } = countedApi({ lines: [counted] })
      let isClosed = false
      const read = routes[`GET ${countPath}`] as Routes[string]
      const { user } = opened('en', path, {
        routes: {
          ...routes,
          [`GET ${countPath}`]: async (body) => {
            const count = (await ((await read(body)) as Response).json()) as StockCount
            const closed = { by: other, at: '2026-12-27T10:30:00.000Z', reason: 'Lost' }
            return Response.json(isClosed ? { ...count, closed } : count)
          },
          [`POST ${countPath}/close`]: () => {
            isClosed = true
            return refusal({ path: [], code: 'closed' })
          },
        },
      })
      await user.click(await screen.findByRole('button', { name: 'Finish the stock take' }))
      const dialog = within(screen.getByRole('dialog'))
      await user.type(dialog.getByLabelText(/^Reason/), 'Mine')
      await user.click(dialog.getByRole('button', { name: 'Finish the stock take' }))
      expect(await dialog.findByText('A colleague has already finished the stock take')).toBeInTheDocument()
      expect(dialog.queryByRole('button', { name: 'Finish the stock take' })).toBeNull()
      expect(screen.queryByText('Stock take finished')).toBeNull()
    })

    it('that a colleague opened first is joined, and one left open goes on', async () => {
      let places: StockPlaces['places'] = [store, { ...fridge, openCountId: idOf('e2') }]
      const { user, router } = opened('en', '/stock/places', {
        routes: {
          ...countedApi().routes,
          [`GET ${stockPath}/places`]: () => Response.json({ places }),
          [`PUT ${stockPath}/counts/*`]: () => refusal({ path: ['placeId'], code: 'already_open' }),
        },
      })
      await screen.findByRole('button', { name: 'Continue the stock take: Soyuducu' })
      places = [{ ...store, openCountId: countId }, fridge]
      await user.click(screen.getByRole('button', { name: 'Start a stock take: Anbar otağı' }))
      await waitFor(() => expect(router.state.location.pathname).toBe(path))
    })
  })
})
