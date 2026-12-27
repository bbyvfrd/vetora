import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Branch, BranchInput, ClinicChange, ClinicSettings } from '@vetora/contracts'
import { languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { i18next, setLanguage } from '../i18n'
import { axeOptions, meOf, problemAnswer, quietSchedule, renderApp, stubApi, violationsOf } from '../test-support'

/** The clinic's details, its logo and its branches (#104; spec #100, stories 8 to 10), seam 4. */

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const me = meOf({ practice: { ...meOf().practice, roles: ['manager'] }, twoFactor: true })
const path = `/api/p/${me.practice.id}`
const main: Branch = {
  id: me.locations[0]?.id ?? '',
  name: 'Nərimanov',
  address: null,
  phone: null,
  isDefault: true,
  version: 1,
}
const alfa: ClinicSettings = {
  displayName: 'Alfa Vet',
  legalName: 'Alfa Vet MMC',
  address: 'Bakı, Nizami 1',
  phone: '+994125550000',
  taxId: null,
  lockAfterMinutes: 10,
  version: 3,
  logoHash: null,
  branches: [main],
}
const image = 'data:image/png;base64,iVBORw0KGgo='

function stubClinic(settings: Partial<ClinicSettings> = {}, language = me.language) {
  const state = { settings: { ...alfa, ...settings }, refused: 0 }
  const answer = (to: Partial<ClinicSettings>) => {
    state.settings = { ...state.settings, ...to, version: state.settings.version + 1 }
    return Response.json(state.settings)
  }
  const asked = stubApi(fetchMock, {
    ...quietSchedule(me),
    'GET /api/me': () => Response.json({ ...me, language }),
    [`GET ${path}/settings`]: () => Response.json(state.settings),
    [`PUT ${path}/settings`]: (body) =>
      state.refused ? problemAnswer(state.refused, 'Changed since') : answer(body as ClinicChange),
    [`GET ${path}/settings/logo`]: () => Response.json({ logo: image }),
    [`PUT ${path}/settings/logo`]: () =>
      state.refused ? problemAnswer(state.refused, 'Not a logo') : answer({ logoHash: 'a1' }),
    [`DELETE ${path}/settings/logo`]: () => answer({ logoHash: null }),
    [`PUT ${path}/locations/*`]: (body) => {
      const { name, ...rest } = body as BranchInput
      if (name === main.name) {
        return Response.json(
          {
            type: 'about:blank',
            title: 'The name is taken',
            status: 409,
            errors: [{ path: ['name'], code: 'name_taken' }],
          },
          { status: 409 },
        )
      }
      return answer({ branches: [main, { id: crypto.randomUUID(), name, ...rest, isDefault: false, version: 1 }] })
    },
    [`PUT ${path}/locations/${main.id}/details`]: (body) =>
      answer({ branches: [{ ...main, ...(body as BranchInput), version: 2 }] }),
  })
  return { state, asked }
}

const opened = async () => {
  const user = userEvent.setup()
  renderApp('/settings/clinic')
  await screen.findByRole('textbox', { name: /Klinikanın adı/ })
  return user
}
const file = (size: number, type = 'image/png') => new File([new Uint8Array(size)], 'logo', { type })
const picker = () => screen.getByLabelText('Loqo seç', { selector: 'input' })

describe('the clinic under Settings (#104, seam 4)', () => {
  beforeEach(() => {
    // jsdom opens no images.
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ close: () => {} })),
    )
    fetchMock.mockReset()
    localStorage.clear()
    dismissToast()
    setLanguage('az')
  })

  it('saves the details, and says there is something to save until then', async () => {
    const { asked } = stubClinic()
    const user = await opened()
    expect(screen.getByRole('button', { name: 'Dəyişiklikləri ləğv et' })).toBeDisabled()
    await user.type(screen.getByRole('textbox', { name: 'VÖEN' }), '1234567891')
    expect(screen.getByText('Yadda saxlanılmamış dəyişikliklər var')).toBeInTheDocument()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Kilidlənmə vaxtı' }), '5')
    await user.clear(screen.getByRole('textbox', { name: 'Ünvan' }))
    await user.click(screen.getByRole('button', { name: 'Dəyişiklikləri yadda saxla' }))
    expect(await screen.findByText('Klinikanın məlumatları yadda saxlanıldı')).toBeInTheDocument()
    expect(asked.find(({ method, path: to }) => method === 'PUT' && to === `${path}/settings`)?.body).toEqual({
      displayName: 'Alfa Vet',
      legalName: 'Alfa Vet MMC',
      address: null,
      phone: '+994125550000',
      taxId: '1234567891',
      lockAfterMinutes: 5,
    })
    expect(screen.queryByText('Yadda saxlanılmamış dəyişikliklər var')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'VÖEN' })).toHaveValue('1234567891')
  })

  it('refuses a clinic without a name and a tax number that is not ten digits; discarded, all is as it was', async () => {
    const { asked } = stubClinic()
    const user = await opened()
    await user.clear(screen.getByRole('textbox', { name: /Klinikanın adı/ }))
    await user.type(screen.getByRole('textbox', { name: 'VÖEN' }), '123')
    await user.click(screen.getByRole('button', { name: 'Dəyişiklikləri yadda saxla' }))
    expect(await screen.findByText('Klinikanın adını daxil edin')).toBeInTheDocument()
    expect(screen.getByText('VÖEN-in 10 rəqəmini daxil edin')).toBeInTheDocument()
    expect(asked.some(({ method }) => method === 'PUT')).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Dəyişiklikləri ləğv et' }))
    expect(screen.getByRole('textbox', { name: /Klinikanın adı/ })).toHaveValue('Alfa Vet')
    expect(screen.queryByText('Klinikanın adını daxil edin')).toBeNull()
  })

  it('a save beaten by a colleague’s keeps what is typed until the page is refreshed', async () => {
    const { state } = stubClinic()
    const user = await opened()
    state.refused = 412
    state.settings = { ...state.settings, displayName: 'Alfa Klinika', version: 9 }
    await user.type(screen.getByRole('textbox', { name: /Klinikanın adı/ }), ' 2')
    await user.click(screen.getByRole('button', { name: 'Dəyişiklikləri yadda saxla' }))
    await user.click(await screen.findByRole('button', { name: 'Yenilə' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: /Klinikanın adı/ })).toHaveValue('Alfa Klinika'))
  })

  it('puts a logo in place, shows it, and takes it off, with the details still being typed', async () => {
    const { asked, state } = stubClinic()
    const user = await opened()
    await user.type(screen.getByRole('textbox', { name: /Klinikanın adı/ }), ' 2')
    await user.upload(picker(), file(10))
    expect(await screen.findByRole('img', { name: 'Klinikanın loqosu' })).toHaveAttribute('src', image)
    expect(screen.getByRole('textbox', { name: /Klinikanın adı/ })).toHaveValue('Alfa Vet 2')
    // The logo made the settings newer, and what is typed is saved against them as they stand.
    await user.click(screen.getByRole('button', { name: 'Dəyişiklikləri yadda saxla' }))
    await waitFor(() => expect(state.settings.displayName).toBe('Alfa Vet 2'))
    await user.click(screen.getByRole('button', { name: 'Loqonu sil' }))
    await waitFor(() => expect(screen.queryByRole('img', { name: 'Klinikanın loqosu' })).toBeNull())
    expect(asked.some(({ method }) => method === 'DELETE')).toBe(true)
  })

  it('refuses a logo that is too large before it is sent, and says when the API finds it is no image', async () => {
    const { asked, state } = stubClinic()
    const user = await opened()
    await user.upload(picker(), file(500 * 1024 + 1))
    expect(await screen.findByText(/Ən çoxu 500\sKB həcmində şəkil seçin/)).toBeInTheDocument()
    expect(asked.some(({ method }) => method === 'PUT')).toBe(false)
    // Called a PNG, and no browser opens it.
    vi.mocked(createImageBitmap).mockRejectedValueOnce(new DOMException('The source image could not be decoded'))
    await user.upload(picker(), file(10))
    expect(await screen.findByText('PNG və ya JPEG şəkli seçin')).toBeInTheDocument()
    expect(asked.some(({ method }) => method === 'PUT')).toBe(false)
    state.refused = 415
    await user.upload(picker(), file(11))
    await waitFor(() => expect(asked.some(({ method }) => method === 'PUT')).toBe(true))
    expect(await screen.findByText('PNG və ya JPEG şəkli seçin')).toBeInTheDocument()
  })

  it('adds a branch under a name of its own, and changes one', async () => {
    stubClinic()
    const user = await opened()
    await user.click(screen.getByRole('button', { name: 'Filial əlavə et' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Filial əlavə et' }))
    await user.type(dialog.getByRole('textbox', { name: /Filialın adı/ }), 'Nərimanov')
    await user.click(dialog.getByRole('button', { name: 'Yadda saxla' }))
    expect(await dialog.findByText('Bu adda filial artıq var')).toBeInTheDocument()
    await user.type(dialog.getByRole('textbox', { name: /Filialın adı/ }), ' 2')
    await user.click(dialog.getByRole('button', { name: 'Yadda saxla' }))
    expect(await screen.findByText('Filial yadda saxlanıldı')).toBeInTheDocument()
    const table = within(screen.getByRole('table', { name: 'Filiallar' }))
    expect(table.getByText('Nərimanov 2')).toBeInTheDocument()

    await user.click(table.getByRole('button', { name: 'Redaktə et: Nərimanov' }))
    const edited = within(await screen.findByRole('dialog', { name: 'Nərimanov' }))
    await user.type(edited.getByRole('textbox', { name: 'Ünvan' }), 'Təbriz 5')
    await user.click(edited.getByRole('button', { name: 'Yadda saxla' }))
    expect(await table.findByText('Təbriz 5')).toBeInTheDocument()
  })

  it.each(languages)('has no accessibility violations (%s)', async (language) => {
    stubClinic({ logoHash: 'a1' }, language)
    renderApp('/settings/clinic')
    await screen.findByRole('img', { name: i18next.getFixedT(language)('clinic.logoNow') })
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  })
})
