import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Me } from '@vetora/contracts'
import { languages } from '@vetora/i18n'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { noteActivity } from '../idle-lock'
import { axeOptions, meOf, problemAnswer, quietSchedule, renderApp, stubApi, violationsOf } from '../test-support'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const aysel = meOf({
  id: '019a3f00-0000-7000-8000-00000000d15c',
  displayName: 'Aysel Quliyeva',
  practice: { ...meOf().practice, roles: ['receptionist'] },
  hasPin: true,
})
const leyla = meOf({ hasPin: true })

/** A computer the vet works on, with the receptionist's PIN too; it answers as the API does while it is locked. */
function stubComputer({ me = leyla, locked = false }: { me?: Me; locked?: boolean } = {}) {
  const state: { me: Me; next?: Me; locked: boolean; signedIn: boolean } = { me, locked, signedIn: true }
  const asked = stubApi(fetchMock, {
    ...quietSchedule(me),
    'GET /api/me': () => {
      if (!state.signedIn) return problemAnswer(401, 'Not signed in')
      return state.locked ? problemAnswer(423, 'Locked') : Response.json(state.me)
    },
    'PUT /api/lock': () => {
      state.locked = true
      return new Response(null, { status: 204 })
    },
    'GET /api/lock/people': () =>
      Response.json({
        clinic: 'Alfa Vet',
        people: [leyla, aysel].map(({ id, displayName, practice }) => ({ id, displayName, roles: practice.roles })),
      }),
    'POST /api/lock/open': (body) => {
      const { personId, pin } = body as { personId: string; pin: string }
      if (pin === '0000') return problemAnswer(429, 'PIN locked')
      if (pin !== '2580') return problemAnswer(403, 'Wrong PIN')
      state.locked = false
      state.me = { ...(state.next ?? (personId === aysel.id ? aysel : leyla)), signedInThemselves: false }
      return new Response(null, { status: 204 })
    },
    'POST /api/auth/sign-out': () => {
      state.signedIn = false
      return new Response(null, { status: 204 })
    },
  })
  return { state, asked }
}

const openAs = async (name: string, pin: string) => {
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name }))
  await user.type(screen.getByLabelText('PIN kod'), pin)
  await user.click(screen.getByRole('button', { name: 'Aç' }))
}

describe('the lock on a shared computer (#103, seam 4)', () => {
  beforeEach(() => {
    vi.useRealTimers()
    fetchMock.mockReset()
    localStorage.clear()
    setLanguage('az')
  })

  it('locks from the rail and names who can open it, and a colleague goes on as themselves on Today (stories 7 and 8)', async () => {
    const { asked } = stubComputer()
    const { router, queryClient } = renderApp('/profile')

    await userEvent.setup().click(await screen.findByRole('link', { name: 'Kilidlə' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Kim işləyir?' })).toBeInTheDocument()
    expect(asked.some(({ method, path }) => method === 'PUT' && path === '/api/lock')).toBe(true)
    await waitFor(() => expect(queryClient.getQueryData(['me'])).toBeUndefined())
    await openAs('Aysel Quliyeva', '2580')

    expect(await screen.findByRole('link', { name: /^Aysel Quliyeva/ })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/')
    expect(asked.find(({ path }) => path === '/api/lock/open')?.body).toEqual({ personId: aysel.id, pin: '2580' })
  })

  it('takes who locked it back to where they were', async () => {
    stubComputer()
    const { router } = renderApp('/profile')
    await userEvent.setup().click(await screen.findByRole('link', { name: 'Kilidlə' }))

    await openAs('Leyla Həsənova', '2580')

    await waitFor(() => expect(router.state.location.pathname).toBe('/profile'))
    // Opened with a PIN: what only a manager may do is a sign in away.
    expect(await screen.findByText('Bu kompüteri PIN kodla açmısınız')).toBeInTheDocument()
  })

  it('leaves nothing of the person before in the page, speaks the next one’s language, and Back does not lock again', async () => {
    const { state, asked } = stubComputer()
    const { router, queryClient } = renderApp('/profile')
    await screen.findByRole('heading', { level: 1, name: 'Profil' })
    await router.navigate({ to: '/status' })
    queryClient.setQueryData(['visit', 'of the person before'], { note: 'theirs' })
    await userEvent.setup().click(await screen.findByRole('link', { name: 'Kilidlə' }))
    await screen.findByRole('heading', { level: 1, name: 'Kim işləyir?' })
    await waitFor(() => expect(queryClient.getQueryData(['visit', 'of the person before'])).toBeUndefined())

    state.next = { ...aysel, language: 'en' }
    await openAs('Aysel Quliyeva', '2580')

    expect(await screen.findByRole('link', { name: 'Today' })).toBeInTheDocument()
    act(() => router.history.back())
    await waitFor(() => expect(router.state.location.pathname).toBe('/profile'))
    expect(asked.filter(({ path }) => path === '/api/lock')).toHaveLength(1)
  })

  it('says beside the field that a PIN is wrong or locked, and leaves the computer locked', async () => {
    stubComputer({ locked: true })
    renderApp('/')

    await openAs('Leyla Həsənova', '1111')
    expect(await screen.findByText('PIN kod düzgün deyil')).toBeInTheDocument()
    expect(screen.getByLabelText('PIN kod')).toHaveValue('')
    await userEvent.setup().type(screen.getByLabelText('PIN kod'), '0000{Enter}')
    expect(await screen.findByText(/15 dəqiqəlik bloklanıb/)).toBeInTheDocument()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Başqa əməkdaş' }))
    expect(await screen.findByRole('button', { name: 'Aysel Quliyeva' })).toBeInTheDocument()
  })

  it('signing in with a password instead ends the session', async () => {
    const { state } = stubComputer({ locked: true })
    const { router } = renderApp('/')

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Şifrə ilə daxil ol' }))

    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'))
    expect(state.signedIn).toBe(false)
  })

  it('locks by itself once nobody was there for the clinic’s minutes, on the page and when it is opened again later (story 8)', async () => {
    const { asked } = stubComputer()
    noteActivity()
    const { router } = renderApp('/profile')
    await screen.findByRole('heading', { level: 1, name: 'Profil' })

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000)
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })

    await waitFor(() => expect(router.state.location.pathname).toBe('/locked'))
    expect(asked.some(({ path }) => path === '/api/lock')).toBe(true)
    vi.restoreAllMocks()
  })

  it('opened again after those minutes, it asks for the PIN before it shows anything', async () => {
    stubComputer()
    localStorage.setItem('vetora.lastActive', String(Date.now() - 11 * 60_000))
    const { router } = renderApp('/profile')

    expect(await screen.findByRole('heading', { level: 1, name: 'Kim işləyir?' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/locked')
  })

  it('never locks out a person who has no PIN', async () => {
    stubComputer({ me: meOf() })
    localStorage.setItem('vetora.lastActive', String(Date.now() - 60 * 60_000))
    renderApp('/profile')

    expect(await screen.findByRole('heading', { level: 1, name: 'Profil' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Kilidlə' })).toBeNull()
  })

  it('a first PIN set long after signing in does not find the computer left alone', async () => {
    const { state } = stubComputer({ me: meOf() })
    noteActivity()
    const { router, queryClient } = renderApp('/profile')
    await screen.findByRole('heading', { level: 1, name: 'Profil' })
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000)

    await userEvent.setup().click(screen.getByRole('heading', { level: 1, name: 'Profil' }))
    state.me = leyla
    await act(() => queryClient.refetchQueries({ queryKey: ['me'] }))

    expect(await screen.findByRole('link', { name: 'Kilidlə' })).toBeInTheDocument()
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(router.state.location.pathname).toBe('/profile')
    vi.restoreAllMocks()
  })

  it('follows another tab that locks the computer or opens it', async () => {
    const { state } = stubComputer()
    const { router } = renderApp('/profile')
    await screen.findByRole('heading', { level: 1, name: 'Profil' })
    const hear = (newValue: string) =>
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', { key: 'vetora.lock', newValue }))
      })

    state.locked = true
    hear('locked 1')
    await screen.findByRole('heading', { level: 1, name: 'Kim işləyir?' })
    state.locked = false
    state.me = { ...aysel, signedInThemselves: false }
    hear('open 2')

    expect(await screen.findByRole('link', { name: /^Aysel Quliyeva/ })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/')
  })

  it.each(languages)('has no axe violations in %s', async (language) => {
    setLanguage(language)
    stubComputer({ locked: true })
    renderApp('/')
    const button = await screen.findByRole('button', { name: 'Leyla Həsənova' })
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    await userEvent.setup().click(button)
    await screen.findByRole('heading', { level: 1, name: 'Leyla Həsənova' })
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  })
})
