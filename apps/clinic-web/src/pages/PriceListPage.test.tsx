import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ListedProducts, ListedServices, NewProduct, NewService } from '@vetora/contracts'
import { languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { i18next, setLanguage } from '../i18n'
import { axeOptions, meOf, problemAnswer, quietSchedule, renderApp, stubApi, violationsOf } from '../test-support'

/** The price list as its manager keeps it, services and products (#105, #106; spec #100, stories 11 to 13), seam 4. */

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const me = meOf({ practice: { ...meOf().practice, roles: ['manager'] }, twoFactor: true })
const path = `/api/p/${me.practice.id}`
type Service = ListedServices['services'][number]
type Product = ListedProducts['products'][number]
const id = (tail: string) => `019a3f00-0000-7000-8000-0000000000${tail}`
const dog = { id: id('d0'), name: { az: 'İt', ru: 'Собака', en: 'Dog' }, breeds: [] }
const cat = { id: id('d1'), name: { az: 'Pişik', ru: 'Кошка', en: 'Cat' }, breeds: [] }

const exam: Service = {
  id: id('51'),
  names: { az: 'Müayinə', ru: 'Осмотр', en: null },
  category: 'consultation',
  priceMinor: 2500,
  currency: 'AZN',
  active: true,
  version: 4,
}
const old: Service = { ...exam, id: id('52'), names: { az: 'Köhnə xidmət', ru: null, en: null }, active: false }
const ketamin: Product = {
  id: id('61'),
  names: { az: 'Ketamin', ru: 'Кетамин', en: 'Ketamine' },
  kind: 'drug',
  stockUnit: 'ml',
  packSize: 10,
  strength: '100 mq/ml',
  concentration: { amount: 100, unit: 'mg' },
  isControlled: true,
  requiresPrescription: true,
  priceMinor: 400,
  minStock: 20,
  doses: [{ speciesId: dog.id, route: null, usualPerKg: 5, maxPerKg: 10, unit: 'mg' }],
  currency: 'AZN',
  active: true,
  inUse: true,
  version: 7,
}

const nameTaken = (language: string) =>
  Response.json(
    {
      type: 'about:blank',
      title: 'The name is taken',
      status: 409,
      errors: [{ path: ['names', language], code: 'name_taken' }],
    },
    { status: 409 },
  )

function stubList(language = me.language) {
  const state = { services: [exam, old], products: [ketamin], stale: false }
  const asked = stubApi(fetchMock, {
    ...quietSchedule(me),
    'GET /api/me': () => Response.json({ ...me, language }),
    [`GET ${path}/species`]: () => Response.json({ species: [dog, cat] }),
    [`GET ${path}/price-list/services`]: () => Response.json({ services: state.services }),
    [`PUT ${path}/price-list/services/${exam.id}/details`]: (body) => {
      if (state.stale) return problemAnswer(412, 'Changed since')
      state.services = [{ ...exam, ...(body as NewService), version: 5 }, old]
      return Response.json({ services: state.services })
    },
    [`PUT ${path}/price-list/services/*`]: (body) => {
      const added = body as NewService
      if (added.names.ru === 'Осмотр') return nameTaken('ru')
      state.services = [...state.services, { ...exam, ...added, id: id('53') }]
      return Response.json({ services: state.services })
    },
    [`GET ${path}/price-list/products`]: () => Response.json({ products: state.products }),
    [`PUT ${path}/price-list/products/${ketamin.id}/details`]: (body) => {
      state.products = [{ ...ketamin, ...(body as NewProduct), version: 8 }]
      return Response.json({ products: state.products })
    },
    [`PUT ${path}/price-list/products/*`]: (body) => {
      state.products = [...state.products, { ...ketamin, ...(body as NewProduct), id: id('62'), inUse: false }]
      return Response.json({ products: state.products })
    },
  })
  const sent = () => asked.filter(({ method }) => method === 'PUT').map(({ body }) => body)
  return { state, asked, sent }
}

const dialogOf = async (button: string, title: string) => {
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: button }))
  return { user, dialog: within(await screen.findByRole('dialog', { name: title })) }
}

beforeEach(() => {
  fetchMock.mockReset()
  localStorage.clear()
  dismissToast()
  setLanguage('az')
})

describe('the services under Settings (#105, seam 4)', () => {
  it('finds a service by any of its names, and shows those off the list only when asked', async () => {
    stubList()
    renderApp('/settings/prices')
    const user = userEvent.setup()
    const table = within(await screen.findByRole('table', { name: 'Qiymət siyahısı' }))
    expect(table.getByRole('row', { name: /Müayinə Müayinə 25,00/ })).toBeInTheDocument()
    expect(table.queryByText('Köhnə xidmət')).toBeNull()
    await user.click(screen.getByRole('checkbox', { name: 'Siyahıdan çıxarılanları göstər' }))
    expect(table.getByRole('row', { name: /Köhnə xidmət Siyahıdan çıxarılıb/ })).toBeInTheDocument()
    await user.type(screen.getByRole('searchbox', { name: 'Xidmət axtarışı' }), 'осмо')
    expect(table.getByText('Redaktə et', { selector: 'button *, button' })).toBeInTheDocument()
    expect(table.queryByText('Köhnə xidmət')).toBeNull()
    await user.type(screen.getByRole('searchbox', { name: 'Xidmət axtarışı' }), 'yox')
    await user.click(await screen.findByRole('button', { name: 'Təmizlə' }))
    expect(screen.getAllByRole('row', { name: /25,00/ })).toHaveLength(2)
  })

  it('lists the services by category, the names in order in each', async () => {
    const { state } = stubList()
    const vaccine: Service = {
      ...exam,
      id: id('54'),
      names: { az: 'Aşı', ru: null, en: null },
      category: 'procedure',
    }
    state.services = [vaccine, exam, { ...exam, id: id('55'), names: { az: 'Ev çağırışı', ru: null, en: null } }]
    renderApp('/settings/prices')
    const rows = within(await screen.findByRole('table', { name: 'Qiymət siyahısı' })).getAllByRole('row')
    expect(rows.slice(1).map((row) => within(row).getAllByRole('cell')[0]?.textContent?.trim())).toEqual([
      'Ev çağırışı',
      'Müayinə',
      'Aşı',
    ])
  })

  it('adds one: a name in one language at least, a category and a price; a name on the list is said at its field', async () => {
    const { sent } = stubList()
    renderApp('/settings/prices')
    const { user, dialog } = await dialogOf('Xidmət əlavə et', 'Xidmət əlavə et')
    await user.click(dialog.getByRole('button', { name: 'Yadda saxla' }))
    expect(await dialog.findByText('Ən azı bir dildə ad daxil edin')).toBeInTheDocument()
    expect(dialog.getByText('Kateqoriyanı seçin')).toBeInTheDocument()
    expect(dialog.getByText('Qiyməti daxil edin, məsələn 25,00')).toBeInTheDocument()
    await user.type(dialog.getByRole('textbox', { name: 'Русский' }), 'Осмотр')
    await user.selectOptions(dialog.getByRole('combobox', { name: /Kateqoriya/ }), 'consultation')
    // A name in Russian is enough.
    await waitFor(() => expect(dialog.queryByText('Ən azı bir dildə ad daxil edin')).toBeNull())
    await user.type(dialog.getByRole('textbox', { name: /Qiymət/ }), '12,5')
    await user.click(dialog.getByRole('button', { name: 'Yadda saxla' }))
    expect(await dialog.findByText(/Bu ad siyahıda artıq var/)).toBeInTheDocument()
    await user.type(dialog.getByRole('textbox', { name: 'Русский' }), ' 2')
    await user.click(dialog.getByRole('button', { name: 'Yadda saxla' }))
    expect(await screen.findByText('Xidmət yadda saxlanıldı')).toBeInTheDocument()
    expect(sent().at(-1)).toEqual({
      names: { az: null, ru: 'Осмотр 2', en: null },
      category: 'consultation',
      priceMinor: 1250,
    })
    expect(await screen.findByRole('row', { name: /Осмотр 2/ })).toBeInTheDocument()
  })

  it('changes a price and takes a service off the list; one a colleague changed first is not saved over', async () => {
    const { state, sent } = stubList()
    renderApp('/settings/prices')
    const { user, dialog } = await dialogOf('Redaktə et: Müayinə', 'Müayinə')
    const price = dialog.getByRole('textbox', { name: /Qiymət/ })
    expect(price).toHaveValue('25,00')
    await user.clear(price)
    await user.type(price, '30')
    await user.click(dialog.getByRole('switch', { name: 'Siyahıdadır' }))
    state.stale = true
    await user.click(dialog.getByRole('button', { name: 'Yadda saxla' }))
    expect(await dialog.findByRole('button', { name: 'Yenilə' })).toBeInTheDocument()
    state.stale = false
    await user.click(dialog.getByRole('button', { name: 'Yadda saxla' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent().at(-1)).toMatchObject({ priceMinor: 3000, active: false })
    expect(screen.queryByRole('row', { name: /30,00/ })).toBeNull()
  })
})

describe('the products under Settings (#106, seam 4)', () => {
  it('adds a medication with a dose for a species, any route', async () => {
    const { sent } = stubList()
    renderApp('/settings/products')
    const { user, dialog } = await dialogOf('Məhsul əlavə et', 'Məhsul əlavə et')
    await user.type(dialog.getByRole('textbox', { name: 'Azərbaycanca' }), 'Meloksikam')
    await user.selectOptions(dialog.getByRole('combobox', { name: /Ölçü vahidi/ }), 'ml')
    await user.type(dialog.getByRole('textbox', { name: /Bir vahidin qiyməti/ }), '0,80')
    await user.type(dialog.getByRole('textbox', { name: /Bir vahiddə təsiredici/ }), '0,5')
    await user.click(dialog.getByRole('button', { name: 'Doza əlavə et' }))
    await user.selectOptions(
      within(dialog.getByRole('region', { name: 'Doza 1' })).getByRole('combobox', { name: /^Növ/ }),
      dog.id,
    )
    await user.type(dialog.getByRole('textbox', { name: /Adi doza/ }), '0,1')
    await user.type(dialog.getByRole('textbox', { name: /Ən yüksək doza/ }), '0,05')
    await user.click(dialog.getByRole('button', { name: 'Yadda saxla' }))
    // The amount without its unit, and a highest dose below the usual one.
    expect(await dialog.findByText('Maddənin vahidini seçin')).toBeInTheDocument()
    expect(dialog.getByText('Adi dozadan az olmayan ədəd daxil edin')).toBeInTheDocument()
    const [substance] = dialog.getAllByRole('combobox', { name: /Maddənin vahidi/ })
    await user.selectOptions(substance as HTMLElement, 'mg')
    await user.clear(dialog.getByRole('textbox', { name: /Ən yüksək doza/ }))
    await user.click(dialog.getByRole('button', { name: 'Yadda saxla' }))
    expect(await screen.findByText('Məhsul yadda saxlanıldı')).toBeInTheDocument()
    expect(sent().at(-1)).toEqual({
      names: { az: 'Meloksikam', ru: null, en: null },
      kind: 'drug',
      stockUnit: 'ml',
      packSize: null,
      strength: null,
      concentration: { amount: 0.5, unit: 'mg' },
      isControlled: false,
      requiresPrescription: false,
      priceMinor: 80,
      minStock: null,
      doses: [{ speciesId: dog.id, route: null, usualPerKg: 0.1, maxPerKg: null, unit: 'mg' }],
    })
  })

  it('one in use keeps its unit and stays controlled; a second dose for the same species is refused, and one removed', async () => {
    const { sent } = stubList()
    renderApp('/settings/products')
    const { user, dialog } = await dialogOf('Redaktə et: Ketamin 100 mq/ml', 'Ketamin 100 mq/ml')
    expect(dialog.getByRole('combobox', { name: /Ölçü vahidi/ })).toBeDisabled()
    expect(dialog.getByRole('switch', { name: 'Nəzarət olunan dərman' })).toBeDisabled()
    expect(dialog.getByRole('switch', { name: 'Reseptlə verilir' })).toBeDisabled()
    await user.click(dialog.getByRole('button', { name: 'Doza əlavə et' }))
    const second = within(dialog.getByRole('region', { name: 'Doza 2' }))
    await user.selectOptions(second.getByRole('combobox', { name: /^Növ/ }), dog.id)
    await user.type(second.getByRole('textbox', { name: /Adi doza/ }), '4')
    await user.click(dialog.getByRole('button', { name: 'Yadda saxla' }))
    expect(await second.findByText('Bu növ və yol üçün doza artıq var')).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Dozanı sil: 1' }))
    await user.click(dialog.getByRole('button', { name: 'Yadda saxla' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent().at(-1)).toMatchObject({
      stockUnit: 'ml',
      isControlled: true,
      requiresPrescription: true,
      doses: [{ speciesId: dog.id, route: null, usualPerKg: 4, maxPerKg: null, unit: 'mg' }],
      active: true,
    })
  })

  it('a controlled medication needs a prescription; a consumable is asked nothing of a medication', async () => {
    stubList()
    renderApp('/settings/products')
    const { user, dialog } = await dialogOf('Məhsul əlavə et', 'Məhsul əlavə et')
    await user.click(dialog.getByRole('switch', { name: 'Nəzarət olunan dərman' }))
    expect(dialog.getByRole('switch', { name: 'Reseptlə verilir' })).toBeChecked()
    await user.click(dialog.getByRole('switch', { name: 'Nəzarət olunan dərman' }))
    await user.click(dialog.getByRole('switch', { name: 'Reseptlə verilir' }))
    await user.selectOptions(dialog.getByRole('combobox', { name: /^Tip/ }), 'consumable')
    expect(dialog.queryByRole('switch', { name: 'Nəzarət olunan dərman' })).toBeNull()
  })

  it.each(languages)('has no accessibility violations, with a product open (%s)', async (language) => {
    stubList(language)
    renderApp('/settings/products')
    const edit = await screen.findByRole('button', {
      name: new RegExp(`^${i18next.getFixedT(language)('action.edit')}`),
    })
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    await userEvent.setup().click(edit)
    await screen.findByRole('dialog')
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  })
})
