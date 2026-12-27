import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Me } from '@vetora/contracts'
import { languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { axeOptions, meOf, problemAnswer, quietSchedule, renderApp, stubApi, violationsOf } from '../test-support'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const manager = meOf({ practice: { ...meOf().practice, roles: ['manager', 'veterinarian'] }, twoFactor: true })
const setUp = {
  uri: 'otpauth://totp/vetora:dr.aliyeva%40alfa?secret=JBSWY3DPEHPK3PXP&issuer=vetora',
  key: 'JBSWY3DPEHPK3PXP',
  recoveryCodes: Array.from({ length: 10 }, (_, at) => `abcd${at}-fghj${at}`),
}
const password = 'my own password'
const none = () => new Response(null, { status: 204 })

/** A person's own login, as the API answers about it; the first code is 123456. */
function stubLogin(me: Me, { signIn = false }: { signIn?: boolean } = {}) {
  const state = { me, signedIn: !signIn }
  const refused = (body: unknown, field: 'current' | 'password') => {
    const typed = (body as Record<string, string>)[field]
    if (typed === 'locked') return problemAnswer(429, 'Login locked')
    return typed === password ? undefined : problemAnswer(403, 'Wrong password')
  }
  const asked = stubApi(fetchMock, {
    ...quietSchedule(me),
    'GET /api/me': () => (state.signedIn ? Response.json(state.me) : problemAnswer(401, 'Not signed in')),
    'POST /api/auth/sign-in/username': () => new Response(null, { status: 202 }),
    'POST /api/auth/sign-in/code': (body) => {
      const { code } = body as { code: string }
      if (code === '000000') return problemAnswer(401, 'Sign in again')
      if (code === '999999') return problemAnswer(429, 'Too many codes')
      if (code !== '123456' && code !== 'abcd1-fghj1') return problemAnswer(401, 'Wrong code')
      state.signedIn = true
      return none()
    },
    'POST /api/auth/sign-out': () => {
      state.signedIn = false
      return none()
    },
    'PUT /api/me/password': (body) => {
      const no = refused(body, 'current')
      if (!no) state.me = { ...state.me, mustDo: null }
      return no ?? none()
    },
    'PUT /api/me/pin': (body) => {
      const no = refused(body, 'password')
      if (!no) state.me = { ...state.me, hasPin: true }
      return no ?? none()
    },
    'POST /api/me/pin/remove': (body) => {
      const no = refused(body, 'password')
      if (!no) state.me = { ...state.me, hasPin: false }
      return no ?? none()
    },
    'POST /api/me/two-factor': (body) => refused(body, 'password') ?? Response.json(setUp),
    'POST /api/me/two-factor/confirm': (body) => {
      if ((body as { code: string }).code !== '123456') return problemAnswer(400, 'Wrong code')
      state.me = { ...manager, mustDo: null }
      return none()
    },
  })
  return { state, asked }
}

describe('signing in with a code (#101, seam 4)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    dismissToast()
    setLanguage('az')
  })

  async function toTheCode() {
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText('Klinika kodu'), 'alfa')
    await user.type(screen.getByLabelText('İstifadəçi adı'), 'dr.aliyeva')
    await user.type(screen.getByLabelText('Şifrə'), password)
    await user.click(screen.getByRole('button', { name: 'Daxil ol' }))
    await screen.findByRole('heading', { level: 1, name: 'Kodu daxil edin' })
    return user
  }

  it('asks a manager for the code after the password and then opens the app; a wrong code says so and stays (story 1)', async () => {
    const { asked } = stubLogin(manager, { signIn: true })
    const { router } = renderApp('/sign-in')
    const user = await toTheCode()

    await user.click(screen.getByRole('button', { name: 'Daxil ol' }))
    expect(screen.getByLabelText('Kod')).toHaveAccessibleDescription(/Kodu daxil edin/)
    await user.type(screen.getByLabelText('Kod'), '111111{Enter}')
    expect(await screen.findByText('Kod düzgün deyil')).toBeInTheDocument()
    expect(screen.getByLabelText('Kod')).toHaveValue('')
    await user.type(screen.getByLabelText('Kod'), '123456{Enter}')

    expect(await screen.findByRole('link', { name: /^Leyla Həsənova/ })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/')
    expect(asked.filter(({ path }) => path === '/api/auth/sign-in/code').map(({ body }) => body)).toEqual([
      { code: '111111' },
      { code: '123456' },
    ])
  })

  it('starts again with the password when the sign in is over, and says when the codes are locked', async () => {
    stubLogin(manager, { signIn: true })
    renderApp('/sign-in')
    let user = await toTheCode()

    await user.type(screen.getByLabelText('Kod'), '000000{Enter}')
    expect(await screen.findByText('Yenidən daxil olun')).toBeInTheDocument()
    expect(screen.getByLabelText('Klinika kodu')).toHaveValue('alfa')
    expect(screen.getByLabelText('Şifrə')).toHaveValue('')

    user = userEvent.setup()
    await user.type(screen.getByLabelText('Şifrə'), `${password}{Enter}`)
    await user.type(await screen.findByLabelText('Kod'), '999999{Enter}')
    expect(await screen.findByText('Kodlar 15 dəqiqəlik bloklanıb')).toBeInTheDocument()
  })
})

describe('what comes before the first page (#101, #102, seam 4)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    dismissToast()
    setLanguage('az')
  })

  it('a manager without an authenticator app sets it up before anything else: the password, the code to scan, its first code, and the recovery codes until they say they kept them (story 1)', async () => {
    const first = meOf({ practice: { ...manager.practice, roles: ['veterinarian'] }, mustDo: 'setUpTwoFactor' })
    const { asked } = stubLogin(first)
    const { router } = renderApp('/profile')
    const user = userEvent.setup()

    await screen.findByRole('heading', { level: 1, name: 'Autentifikator tətbiqini qoşun' })
    expect(router.state.location.pathname).toBe('/two-factor')
    await user.type(screen.getByLabelText(/Hazırkı şifrə/), 'wrong{Enter}')
    await waitFor(() =>
      expect(screen.getByLabelText(/Hazırkı şifrə/)).toHaveAccessibleDescription('Şifrə düzgün deyil'),
    )
    await user.clear(screen.getByLabelText(/Hazırkı şifrə/))
    await user.type(screen.getByLabelText(/Hazırkı şifrə/), `${password}{Enter}`)

    expect(await screen.findByRole('img', { name: 'Tətbiqdə bu QR kodu skan edin' })).toBeInTheDocument()
    expect(screen.getByText('JBSW Y3DP EHPK 3PXP')).toBeInTheDocument()
    await user.type(screen.getByLabelText(/Tətbiqin göstərdiyi kod/), '000000{Enter}')
    expect(await screen.findByText(/Kod düzgün deyil/)).toBeInTheDocument()
    await user.clear(screen.getByLabelText(/Tətbiqin göstərdiyi kod/))
    await user.type(screen.getByLabelText(/Tətbiqin göstərdiyi kod/), '123456{Enter}')

    const codes = await screen.findByRole('list', { name: 'Bərpa kodları' })
    expect(
      within(codes)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(setUp.recoveryCodes)
    // Nothing is asked again before the person has kept them, or the guard would take the codes away.
    expect(asked.filter(({ path }) => path === '/api/me')).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Kodları saxlamışam' }))

    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(await screen.findByText('Autentifikator tətbiqi qoşuldu')).toBeInTheDocument()
  })

  it('a person whose password the manager made chooses their own first, typed twice (story 3)', async () => {
    const { asked } = stubLogin(meOf({ mustDo: 'choosePassword' }))
    const { router } = renderApp('/')
    const user = userEvent.setup()

    await screen.findByRole('heading', { level: 1, name: 'Öz şifrənizi seçin' })
    await user.type(screen.getByLabelText(/Hazırkı şifrə/), password)
    const repeat = screen.getByLabelText(/^Yeni şifrə təkrar/)
    await user.type(screen.getByLabelText(/^Yeni şifrə(?! təkrar)/), password)
    await user.type(repeat, `${password}{Enter}`)
    expect(await screen.findByText('Hazırkı şifrədən fərqli şifrə seçin')).toBeInTheDocument()
    await user.clear(repeat)
    await user.clear(screen.getByLabelText(/^Yeni şifrə(?! təkrar)/))
    await user.type(screen.getByLabelText(/^Yeni şifrə(?! təkrar)/), 'short')
    await user.tab()
    expect(await screen.findByText('10-128 simvol daxil edin')).toBeInTheDocument()
    await user.type(screen.getByLabelText(/^Yeni şifrə(?! təkrar)/), ' no longer')
    await user.type(screen.getByLabelText(/^Yeni şifrə təkrar/), 'something else{Enter}')
    expect(await screen.findByText('Şifrələr eyni deyil')).toBeInTheDocument()
    await user.clear(screen.getByLabelText(/^Yeni şifrə təkrar/))
    await user.type(screen.getByLabelText(/^Yeni şifrə təkrar/), 'short no longer{Enter}')

    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(asked.find(({ path }) => path === '/api/me/password')?.body).toEqual({
      current: password,
      password: 'short no longer',
    })
  })

  it.each(languages)('has no axe violations in %s', async (language) => {
    stubLogin(meOf({ language, mustDo: 'setUpTwoFactor' }))
    renderApp('/')
    const user = userEvent.setup()
    const field = await waitFor(() => {
      const found = document.querySelector<HTMLInputElement>('input[type=password]')
      if (!found) throw new Error('no password field yet')
      return found
    })
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    await user.type(field, `${password}{Enter}`)
    await screen.findByRole('img', { name: /QR/ })
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    await user.type(screen.getByRole('textbox'), '123456{Enter}')
    await screen.findByRole('list')
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  })
})

describe("a person's own login on the profile (#101, #103, seam 4)", () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    dismissToast()
    setLanguage('az')
  })

  it('changes the password, saying beside the field when the present one is wrong or was tried too often (story 3)', async () => {
    stubLogin(meOf())
    renderApp('/profile')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Şifrəni dəyiş' }))
    const dialog = await screen.findByRole('dialog', { name: 'Şifrəni dəyiş' })
    const fill = async (current: string) => {
      await user.clear(within(dialog).getByLabelText(/Hazırkı şifrə/))
      await user.type(within(dialog).getByLabelText(/Hazırkı şifrə/), current)
      await user.click(within(dialog).getByRole('button', { name: 'Yadda saxla' }))
    }
    await user.type(within(dialog).getByLabelText(/^Yeni şifrə(?! təkrar)/), 'a brand new one')
    await user.type(within(dialog).getByLabelText(/Yeni şifrə təkrar/), 'a brand new one')

    await fill('wrong')
    expect(await within(dialog).findByText('Şifrə düzgün deyil')).toBeInTheDocument()
    await fill('locked')
    expect(await within(dialog).findByText(/Çox səhv cəhd oldu/)).toBeInTheDocument()
    await fill(password)

    expect(await screen.findByText('Şifrə dəyişdirildi')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('sets a PIN, refusing an obvious one, after which the rail offers the lock; and removes it (story 7)', async () => {
    const { asked } = stubLogin(meOf())
    renderApp('/profile')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'PIN kod təyin et' }))
    const dialog = await screen.findByRole('dialog', { name: 'PIN kod təyin et' })
    await user.type(within(dialog).getByLabelText(/Hazırkı şifrə/), password)
    await user.type(within(dialog).getByLabelText(/Yeni PIN kod/), '1234')
    await user.click(within(dialog).getByRole('button', { name: 'Yadda saxla' }))
    expect(await within(dialog).findByText(/tapmaq asandır/)).toBeInTheDocument()
    await user.clear(within(dialog).getByLabelText(/Yeni PIN kod/))
    await user.type(within(dialog).getByLabelText(/Yeni PIN kod/), '2580')
    await user.click(within(dialog).getByRole('button', { name: 'Yadda saxla' }))

    expect(await screen.findByRole('link', { name: 'Kilidlə' })).toBeInTheDocument()
    expect(asked.find(({ path }) => path === '/api/me/pin')?.body).toEqual({ password, pin: '2580' })
    await user.click(screen.getByRole('button', { name: 'PIN kodu sil' }))
    const removal = await screen.findByRole('dialog', { name: 'PIN kodu sil' })
    await user.type(within(removal).getByLabelText(/Hazırkı şifrə/), 'wrong{Enter}')
    expect(await within(removal).findByText('Şifrə düzgün deyil')).toBeInTheDocument()
    await user.clear(within(removal).getByLabelText(/Hazırkı şifrə/))
    await user.type(within(removal).getByLabelText(/Hazırkı şifrə/), password)
    await user.click(within(removal).getByRole('button', { name: 'PIN kodu sil' }))
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Kilidlə' })).toBeNull())
  })

  it('offers no PIN to somebody who is only a manager, and a new phone to one with an app', async () => {
    stubLogin({ ...manager, practice: { ...manager.practice, roles: ['manager'] } })
    const { router } = renderApp('/profile')

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Yeni telefon qoş' }))

    await waitFor(() => expect(router.state.location.pathname).toBe('/two-factor'))
    expect(await screen.findByText(/əvvəlki telefondakı kodlar/)).toBeInTheDocument()
    // Left at the code to scan, the earlier phone stays as it was.
    await userEvent.setup().type(screen.getByLabelText(/Hazırkı şifrə/), `${password}{Enter}`)
    await screen.findByRole('img', { name: 'Tətbiqdə bu QR kodu skan edin' })
    await userEvent.setup().click(screen.getByRole('button', { name: 'İmtina' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/profile'))
    expect(screen.queryByRole('button', { name: /PIN/ })).toBeNull()
  })
})
