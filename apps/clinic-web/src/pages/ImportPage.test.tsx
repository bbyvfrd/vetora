import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  type ClientListPreview,
  type DebtListPreview,
  IMPORT_CELL_MAX,
  IMPORT_ROWS_MAX,
  type Imports,
} from '@vetora/contracts'
import { languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { i18next, setLanguage } from '../i18n'
import { axeOptions, meOf, problemAnswer, quietSchedule, renderApp, stubApi, violationsOf } from '../test-support'

/** The clinic's own lists brought in under Settings (#109 to #111; spec #108), seam 4. */

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const me = meOf({ practice: { ...meOf().practice, roles: ['manager'] }, twoFactor: true })
const path = `/api/p/${me.practice.id}/imports`
const by = { id: '019a0000-0000-7000-8000-000000000001', displayName: 'Dr. Əliyeva' }
const made: Imports['imports'][number] = {
  id: '019a0000-0000-7000-8000-00000000000a',
  kind: 'clients_pets',
  fileName: 'müştərilər.xlsx',
  importedAt: '2026-12-27T08:30:00.000Z',
  importedBy: by,
  reverted: null,
  clients: 2,
  patients: 3,
  breeds: 1,
  debtMinor: 0,
  currency: 'AZN',
}
const key = 'a'.repeat(64)
const clientsPreview: ClientListPreview = {
  key,
  rows: [
    { owner: 'new', patient: 'new', problems: [{ field: 'breed', code: 'new_breed' }] },
    { owner: null, patient: null, problems: [{ field: 'species', code: 'unreadable' }] },
    { owner: 'known', patient: 'known', problems: [] },
  ],
  clients: 1,
  patients: 1,
  breeds: 1,
}
const debtsPreview: DebtListPreview = {
  key,
  rows: [
    {
      debt: 'new',
      client: { id: by.id, lastName: 'Əliyev', firstName: 'Rauf', patronymic: null },
      problems: [{ field: 'ownerName', code: 'other_name' }],
    },
    { debt: null, client: null, problems: [{ field: 'phone', code: 'not_found' }] },
    { debt: null, client: null, problems: [] },
  ],
  clients: 1,
  totalMinor: 125_050,
  currency: 'AZN',
}

function stubImports(first: Partial<Imports> = {}, language = me.language) {
  const state: { imports: Imports; refused: Response | null; waits: Promise<void> | null } = {
    imports: { closedAt: null, imports: [], ...first },
    refused: null,
    waits: null,
  }
  const answer = (now: Partial<Imports>) => {
    if (state.refused) return state.refused.clone()
    state.imports = { ...state.imports, ...now }
    return Response.json(state.imports)
  }
  const reverted = { at: '2026-12-27T09:00:00.000Z', by }
  const asked = stubApi(fetchMock, {
    ...quietSchedule(me),
    'GET /api/me': () => Response.json({ ...me, language }),
    [`GET ${path}`]: () => Response.json(state.imports),
    [`POST ${path}/clients/preview`]: async () => {
      await state.waits
      return Response.json(clientsPreview)
    },
    [`POST ${path}/debts/preview`]: () => Response.json(debtsPreview),
    [`PUT ${path}/*`]: () => answer({ imports: [made] }),
    [`POST ${path}/${made.id}/revert`]: () => answer({ imports: [{ ...made, reverted }] }),
    [`POST ${path}/close`]: () => answer({ closedAt: '2026-12-27T10:00:00.000Z' }),
  })
  return { state, asked }
}

const opened = async () => {
  const user = userEvent.setup()
  renderApp('/settings/import')
  await screen.findByRole('table', { name: 'İdxal olunmuş siyahılar' })
  return user
}
const clients = [
  'Sahibin tam adı;Telefon;Ləqəb;Növ;Cins;Qeyd',
  'Əliyeva Aygün;0501234567;Ağca;pişik;Van;sakit',
  'Quliyev Orxan;0551112233;Kiki;çinçilla;;',
  `Məmmədov Rəşad;0552223344;Rex;it;Alabay;${'x'.repeat(IMPORT_CELL_MAX + 1)}`,
].join('\r\n')
const debts =
  'Sahibin tam adı;Telefon;Borc\nƏliyeva Aygün;0501234567;1 250,50\nYad Adam;0559998877;20\nMəmmədov Rəşad;0552223344;0'
const choose = async (user: ReturnType<typeof userEvent.setup>, text: BlobPart, name = 'siyahı.csv') =>
  user.upload(screen.getByLabelText('Fayl seç', { selector: 'input' }), new File([text], name, { type: 'text/csv' }))
const columnOf = (name: string | RegExp) => screen.getByRole('combobox', { name })
const button = (name: string) => screen.getByRole('button', { name })
const checkList = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: 'Siyahını yoxla' }))
  return within(await screen.findByRole('region', { name: 'Nə idxal olunacaq' }))
}

describe('the clinic’s own lists (#109 to #111, seam 4)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    dismissToast()
    setLanguage('az')
  })

  it('reads a list, knows its columns, shows what it would do, and brings it in', async () => {
    const { asked } = stubImports()
    const user = await opened()
    expect(screen.getByText('Hələ heç bir siyahı idxal olunmayıb')).toBeInTheDocument()
    await choose(user, clients)
    expect(await screen.findByText('siyahı.csv: 3 sətir')).toBeInTheDocument()
    expect(columnOf('Sahibin tam adı')).toHaveDisplayValue('Sahibin tam adı')
    expect(columnOf('Pasiyentin adı')).toHaveDisplayValue('Ləqəb')
    expect(columnOf('Rəng')).toHaveDisplayValue('Siyahıda yoxdur')
    expect(screen.getByText('Məsələn: Ağca')).toBeInTheDocument()
    expect(screen.getByText('İdxal olunmayacaq sütunlar: Qeyd')).toBeInTheDocument()

    // The breeds were on the wrong column for this clinic: what is chosen by hand is what is sent.
    await user.selectOptions(columnOf('Rəng'), 'Qeyd')
    await user.selectOptions(columnOf('Müştərilərin ünsiyyət dili'), 'ru')
    const preview = await checkList(user)
    expect(asked.find(({ path: to }) => to === `${path}/clients/preview`)?.body).toEqual({
      language: 'ru',
      rows: [
        {
          ownerName: 'Əliyeva Aygün',
          phone: '0501234567',
          petName: 'Ağca',
          species: 'pişik',
          breed: 'Van',
          colour: 'sakit',
        },
        {
          ownerName: 'Quliyev Orxan',
          phone: '0551112233',
          petName: 'Kiki',
          species: 'çinçilla',
        },
        expect.objectContaining({ petName: 'Rex', colour: 'x'.repeat(IMPORT_CELL_MAX) }),
      ],
    })
    expect(preview.getByText('Əlavə olunacaq: 1 müştəri, 1 pasiyent, 1 cins')).toBeInTheDocument()
    expect(preview.getByText('Klinikada artıq var: 1 sətir')).toBeInTheDocument()
    expect(preview.getByText('İdxal olunmayacaq: 1 sətir')).toBeInTheDocument()
    // The rows left out come first; the row's number is the one Excel shows.
    expect(preview.getAllByRole('row')).toHaveLength(2)
    const refused = within(preview.getByRole('row', { name: /^3 / }))
    expect(refused.getByText('İdxal olunmur')).toBeInTheDocument()
    expect(refused.getByText('Növ: oxunmur')).toBeInTheDocument()
    await user.click(preview.getByRole('radio', { name: 'Diqqət tələb edən sətirlər (1)' }))
    expect(preview.getByText('Cins: cinslərə əlavə olunacaq')).toBeInTheDocument()
    await user.click(preview.getByRole('radio', { name: 'Bütün sətirlər (3)' }))
    expect(within(preview.getByRole('row', { name: /^4 / })).getByText('Artıq var')).toBeInTheDocument()

    await user.click(preview.getByRole('button', { name: 'İdxal et' }))
    expect(await screen.findByText('Siyahı idxal olundu')).toBeInTheDocument()
    const sent = asked.find(({ method }) => method === 'PUT')
    expect(sent?.path).toMatch(new RegExp(`^${path}/[0-9a-f-]{36}/clients$`))
    expect(sent?.body).toMatchObject({ key, fileName: 'siyahı.csv', language: 'ru' })
    expect(screen.queryByRole('region', { name: 'Nə idxal olunacaq' })).toBeNull()
    expect(screen.getByRole('cell', { name: /^2\smüştəri, 3\spasiyent, 1\scins$/ })).toBeInTheDocument()
  })

  it('asks for the column of the owner, and forgets the preview when a column changes', async () => {
    const { asked } = stubImports()
    const user = await opened()
    await choose(user, 'Kim;Nömrə\nƏliyeva;050')
    await user.click(await screen.findByRole('button', { name: 'Siyahını yoxla' }))
    expect(await screen.findByText('Sahibin adı olan sütunu seçin')).toBeInTheDocument()
    expect(asked.some(({ method }) => method === 'POST')).toBe(false)
    await user.selectOptions(columnOf(/Sahibin soyadı/), 'Kim')
    await checkList(user)
    await user.selectOptions(columnOf('Telefon'), 'Siyahıda yoxdur')
    expect(screen.queryByRole('region', { name: 'Nə idxal olunacaq' })).toBeNull()
  })

  it('says what is wrong with a file it cannot read, and with one that is too long', async () => {
    stubImports()
    const user = await opened()
    await choose(user, new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), 'köhnə.xls')
    expect(await screen.findByText('Bu, köhnə formatlı Excel faylıdır')).toBeInTheDocument()
    await choose(user, `Sahib\n${'a\n'.repeat(IMPORT_ROWS_MAX + 1)}`)
    expect(await screen.findByText('Bu siyahı çox uzundur')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Siyahını yoxla' })).toBeNull()
    await choose(user, `Sahib\n${'a\n'.repeat(IMPORT_ROWS_MAX)}`)
    expect(await screen.findByRole('button', { name: 'Siyahını yoxla' })).toBeInTheDocument()
    expect(screen.queryByText('Bu siyahı çox uzundur')).toBeNull()
  })

  it('holds the debts to the total of the clinic’s own books', async () => {
    const { asked, state } = stubImports()
    const user = await opened()
    await user.click(screen.getByRole('radio', { name: 'Əvvəlki borclar' }))
    await choose(user, debts)
    const preview = await checkList(user)
    expect(preview.getByText(/Əlavə olunacaq: 1 müştəri, 1.250,50/)).toBeInTheDocument()
    await user.click(preview.getByRole('radio', { name: 'Bütün sətirlər (3)' }))
    expect(preview.getByText('Telefon: klinikada belə müştəri yoxdur')).toBeInTheDocument()
    expect(preview.getByText('Borc yoxdur')).toBeInTheDocument()
    expect(preview.getByText('Sahibin tam adı: telefon eynidir, klinikada adı: Əliyev Rauf')).toBeInTheDocument()
    expect(preview.getByText('Diqqət tələb edir: 1 sətir')).toBeInTheDocument()
    const total = preview.getByRole('textbox', { name: /Öz hesabınıza görə/ })
    await user.type(total, '1270,50')
    await user.click(preview.getByRole('button', { name: 'İdxal et' }))
    expect(await preview.findByText(/Siyahının cəmi: 1.250,50/)).toBeInTheDocument()
    expect(asked.some(({ method }) => method === 'PUT')).toBe(false)

    await user.clear(total)
    await user.type(total, '1250,50')
    state.refused = Response.json(
      { status: 409, title: 'Changed', errors: [{ path: ['key'], code: 'changed' }] },
      { status: 409 },
    )
    await user.click(preview.getByRole('button', { name: 'İdxal et' }))
    expect(await preview.findByText('Yoxlamadan sonra klinikada nəsə dəyişib')).toBeInTheDocument()
    expect(preview.getByRole('button', { name: 'İdxal et' })).toBeDisabled()
    state.refused = null
    const again = await checkList(user)
    await user.type(again.getByRole('textbox', { name: /Öz hesabınıza görə/ }), '1250,50')
    await user.click(again.getByRole('button', { name: 'İdxal et' }))
    expect(await screen.findByText('Siyahı idxal olundu')).toBeInTheDocument()
    const puts = asked.filter(({ method }) => method === 'PUT')
    expect(puts.at(-1)?.body).toMatchObject({ totalMinor: 125_050, key })
    expect(puts.at(-1)?.path).not.toBe(puts[0]?.path)
  })

  it('takes an import back once it is asked, and says why one cannot be', async () => {
    const { state } = stubImports({ imports: [made] })
    const user = await opened()
    await user.click(button('Geri qaytar: müştərilər.xlsx'))
    const dialog = within(await screen.findByRole('dialog', { name: 'Bu idxal geri qaytarılsın?' }))
    expect(dialog.getByText(/2 müştəri, 3 pasiyent, 1 cins/)).toBeInTheDocument()
    state.refused = problemAnswer(409, 'In use', 'vetora.import_in_use')
    await user.click(dialog.getByRole('button', { name: 'Geri qaytar' }))
    expect(await dialog.findByText('Bu idxalı geri qaytarmaq olmur')).toBeInTheDocument()
    expect(dialog.queryByText(/silinəcək/)).toBeNull()
    state.refused = null
    await user.click(dialog.getByRole('button', { name: 'Geri qaytar' }))
    expect(await screen.findByText('İdxal geri qaytarıldı')).toBeInTheDocument()
    expect(screen.getByText(/Geri qaytarılıb: Dr\. Əliyeva, 27\.12\.2026 13:00/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Geri qaytar: müştərilər.xlsx' })).toBeNull()
  })

  it('closes the import for good', async () => {
    stubImports({ imports: [made] })
    const user = await opened()
    await user.click(button('İdxalı bağla'))
    const dialog = within(await screen.findByRole('dialog', { name: 'İdxal bağlansın?' }))
    await user.click(dialog.getByRole('button', { name: 'İdxalı bağla' }))
    expect(await screen.findByText('İdxal 27.12.2026 tarixində bağlanıb')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /İdxalı bağla|Fayl seç|Geri qaytar/ })).toBeNull()
    expect(screen.getByText('müştərilər.xlsx')).toBeInTheDocument()
  })

  it('drops the answer to a question asked before a column changed', async () => {
    const { state } = stubImports()
    const user = await opened()
    await choose(user, clients)
    let release = () => {}
    state.waits = new Promise<void>((resolve) => {
      release = resolve
    })
    await user.click(await screen.findByRole('button', { name: 'Siyahını yoxla' }))
    await user.selectOptions(columnOf('Rəng'), 'Qeyd')
    release()
    await waitFor(() => expect(button('Siyahını yoxla')).toBeEnabled())
    expect(screen.queryByRole('region', { name: 'Nə idxal olunacaq' })).toBeNull()
  })

  it('shows it closed when a colleague closed it before an import was undone', async () => {
    const { state } = stubImports({ imports: [made] })
    const user = await opened()
    await user.click(button('Geri qaytar: müştərilər.xlsx'))
    state.refused = problemAnswer(409, 'Closed', 'vetora.import_closed')
    state.imports = { ...state.imports, closedAt: '2026-12-27T10:00:00.000Z' }
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Geri qaytar' }))
    expect(await screen.findByText('İdxal 27.12.2026 tarixində bağlanıb')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows it closed when a colleague closed it before the list was brought in', async () => {
    const { state } = stubImports()
    const user = await opened()
    await choose(user, clients)
    const preview = await checkList(user)
    state.refused = problemAnswer(409, 'Closed', 'vetora.import_closed')
    state.imports = { ...state.imports, closedAt: '2026-12-27T10:00:00.000Z' }
    await user.click(preview.getByRole('button', { name: 'İdxal et' }))
    expect(await screen.findByText('İdxal 27.12.2026 tarixində bağlanıb')).toBeInTheDocument()
  })

  it.each(languages)('has no accessibility violations (%s)', async (language) => {
    stubImports({ imports: [made] }, language)
    const t = i18next.getFixedT(language)
    const user = userEvent.setup()
    renderApp('/settings/import')
    const picker = await screen.findByLabelText(t('import.choose'), { selector: 'input' })
    await user.upload(picker, new File([clients], 'list.csv', { type: 'text/csv' }))
    await user.click(await screen.findByRole('button', { name: t('import.check') }))
    await screen.findByRole('region', { name: t('import.preview') })
    await waitFor(() => expect(screen.getAllByRole('table')).toHaveLength(2))
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  })
})
