import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Me } from '@vetora/contracts'
import { languages } from '@vetora/i18n'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from './i18n'
import { axeOptions, meOf, problemAnswer, quietSchedule, renderApp, stubApi, violationsOf } from './test-support'

// The typed client (src/api/client.ts) captures globalThis.fetch when it is created, at import, so the stub is
// installed before the imports above run.
const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

/** The shell's words in each language, from the design system glossary through packages/i18n. */
const words = {
  az: {
    nav: 'Əsas naviqasiya',
    skip: 'Məzmuna keç',
    title: 'Bu gün',
    empty: 'Bu gün qəbul yoxdur',
    status: 'API vəziyyəti',
    account: 'Leyla Həsənova Baytar həkim · Alfa Vet',
  },
  ru: {
    nav: 'Основная навигация',
    skip: 'Перейти к содержимому',
    title: 'Сегодня',
    empty: 'Сегодня приёмов нет',
    status: 'Состояние API',
    account: 'Leyla Həsənova Ветеринарный врач · Alfa Vet',
  },
  en: {
    nav: 'Main navigation',
    skip: 'Skip to content',
    title: 'Today',
    empty: 'No visits today',
    status: 'API status',
    account: 'Leyla Həsənova Veterinarian · Alfa Vet',
  },
} as const

/** The API as a signed in vet's browser finds it: `/api/me` answers while `signedIn` holds, then 401. */
function stubSignedIn(me: Me = meOf()) {
  const state = { signedIn: true }
  const asked = stubApi(fetchMock, {
    'GET /api/me': () => (state.signedIn ? Response.json(me) : problemAnswer(401, 'Not signed in')),
    [`GET /api/p/${me.practice.id}/visits`]: () =>
      state.signedIn ? Response.json({ day: '2026-10-27', visits: [] }) : problemAnswer(401, 'Not signed in'),
    ...quietSchedule(me),
    'GET /api/health': () =>
      Response.json({ status: 'ok', version: '0.1.0', database: 'ok', time: '2026-10-26T08:00:00.000Z' }),
  })
  return { state, asked }
}

describe('the shell around the signed in pages (spec #9 seam 1, spec #18 seam 3: the real router with the real translations)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    setLanguage('az')
  })

  it('lands on Today inside the shell: a named rail, the h1 in the header, then the body with its empty state', async () => {
    stubSignedIn()
    renderApp('/')

    const main = await screen.findByRole('main')
    const title = await within(main).findByRole('heading', { level: 1, name: 'Bu gün' })
    expect(screen.getByRole('navigation', { name: 'Əsas naviqasiya' })).toBeInTheDocument()
    const empty = await within(main).findByText('Bu gün qəbul yoxdur')
    expect(title.compareDocumentPosition(empty) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('lists the routed places, Today first and marked as the page, then the Schedule (#80), the due list (#93), the patients (#84), the clients (#62), the sales (#76), the stock (#69), the controlled drugs (#56) and the status page; the account entry names the person, their role and clinic, and leads to their profile (story 11)', async () => {
    stubSignedIn()
    renderApp('/')
    await screen.findByRole('heading', { level: 1, name: 'Bu gün' })

    const links = within(screen.getByRole('navigation', { name: 'Əsas naviqasiya' })).getAllByRole('link')
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/',
      '/schedule',
      '/due',
      '/patients',
      '/clients',
      '/sales',
      '/stock',
      '/controlled-drugs',
      '/status',
      '/profile',
    ])
    expect(links[0]).toHaveAccessibleName('Bu gün')
    expect(links[0]).toHaveAttribute('aria-current', 'page')
    expect(links[1]).toHaveAccessibleName('Təqvim')
    expect(links[2]).toHaveAccessibleName('Vaxtı çatanlar')
    expect(links[3]).toHaveAccessibleName('Pasiyentlər')
    expect(links[4]).toHaveAccessibleName('Müştərilər')
    expect(links[5]).toHaveAccessibleName('Aptek')
    expect(links[6]).toHaveAccessibleName('Anbar')
    expect(links[7]).toHaveAccessibleName('Nəzarət olunan dərmanlar')
    expect(links[8]).toHaveAccessibleName('API vəziyyəti')
    expect(links[8]).not.toHaveAttribute('aria-current')
    expect(links[9]).toHaveAccessibleName(words.az.account)
    // The temporary language switch is gone from the rail: the language lives in the profile (spec #18).
    expect(screen.queryByRole('combobox')).toBeNull()

    await userEvent.setup().click(links[8] as HTMLElement)
    expect(await screen.findByRole('heading', { level: 1, name: 'API vəziyyəti' })).toBeInTheDocument()
    expect(links[8]).toHaveAttribute('aria-current', 'page')
  })

  it('offers Settings to a manager, and the lock to who has a PIN (#102, #103)', async () => {
    const me = meOf()
    stubSignedIn(meOf({ practice: { ...me.practice, roles: ['manager', 'veterinarian'] }, hasPin: true }))
    renderApp('/')
    await screen.findByRole('heading', { level: 1, name: 'Bu gün' })
    const rail = within(screen.getByRole('navigation', { name: 'Əsas naviqasiya' }))
    expect(rail.getByRole('link', { name: 'Ayarlar' })).toHaveAttribute('href', '/settings')
    expect(rail.getByRole('link', { name: 'Kilidlə' })).toHaveAttribute('href', '/locked')
  })

  it('a manager who lost the role meanwhile is asked who they are again when the API refuses them, and leaves a page no longer theirs', async () => {
    const manager = meOf({ practice: { ...meOf().practice, roles: ['manager', 'veterinarian'] } })
    const state = { me: manager }
    const asked = stubApi(fetchMock, {
      ...quietSchedule(manager),
      'GET /api/me': () => Response.json(state.me),
      [`GET /api/p/${manager.practice.id}/staff`]: () => {
        state.me = meOf()
        return problemAnswer(403, 'Not permitted for these roles')
      },
    })
    const { router } = renderApp('/settings/staff')

    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Bu gün' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Ayarlar' })).toBeNull()
    expect(asked.filter(({ path }) => path === '/api/me').length).toBeLessThan(4)
  })

  it('offers the controlled drugs only to those who may read their register, and sends anyone else home from its address (RX-4, #56)', async () => {
    const me = meOf()
    stubSignedIn(meOf({ practice: { ...me.practice, roles: ['assistant', 'receptionist'] } }))
    const { router } = renderApp('/controlled-drugs')
    await screen.findByRole('heading', { level: 1, name: 'Bu gün' })
    expect(router.state.location.pathname).toBe('/')
    expect(screen.queryByRole('link', { name: 'Nəzarət olunan dərmanlar' })).toBeNull()
  })

  it.each([
    '/patients',
    '/patients/019a3f00-0000-7000-8000-0000000000e1',
    '/clients',
    '/clients/019a3f00-0000-7000-8000-00000000c1e1',
    '/sales',
    '/sales/019a3f00-0000-7000-8000-00000000c1e1',
  ])(
    'offers the patients, the clients and the sales only to those who may read them, and sends a groomer home from %s (#62, #76, #84)',
    async (path) => {
      const me = meOf()
      stubSignedIn(meOf({ practice: { ...me.practice, roles: ['groomer'] } }))
      const { router } = renderApp(path)
      await screen.findByRole('heading', { level: 1, name: 'Bu gün' })
      expect(router.state.location.pathname).toBe('/')
      expect(screen.queryByRole('link', { name: 'Pasiyentlər' })).toBeNull()
      expect(screen.queryByRole('link', { name: 'Müştərilər' })).toBeNull()
      expect(screen.queryByRole('link', { name: 'Aptek' })).toBeNull()
    },
  )

  it('puts the skip link first in the tab order, then the places, then the account entry, and the skip link focuses the page', async () => {
    stubSignedIn()
    renderApp('/')
    await screen.findByRole('heading', { level: 1, name: 'Bu gün' })
    const user = userEvent.setup()

    await user.tab()
    expect(screen.getByRole('link', { name: 'Məzmuna keç' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('link', { name: 'Bu gün' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('link', { name: 'Təqvim' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('link', { name: 'Vaxtı çatanlar' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('link', { name: 'Pasiyentlər' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('link', { name: 'Müştərilər' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('link', { name: 'Aptek' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('link', { name: 'Anbar' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('link', { name: 'Nəzarət olunan dərmanlar' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('link', { name: 'API vəziyyəti' })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('link', { name: words.az.account })).toHaveFocus()

    for (let back = 0; back < 10; back += 1) await user.tab({ shift: true })
    await user.keyboard('{Enter}')
    expect(screen.getByRole('main')).toHaveFocus()
  })

  it.each(languages)(
    "speaks the language saved to the person's login, %s, whatever this computer chose before, with no axe violation (story 12)",
    async (language) => {
      stubSignedIn(meOf({ language }))
      setLanguage(language === 'az' ? 'en' : 'az')
      renderApp('/')

      const expected = words[language]
      expect(await screen.findByRole('heading', { level: 1, name: expected.title })).toBeInTheDocument()
      expect(screen.getByRole('navigation', { name: expected.nav })).toBeInTheDocument()
      expect(screen.getByRole('link', { name: expected.skip })).toBeInTheDocument()
      expect(screen.getByRole('link', { name: expected.status })).toBeInTheDocument()
      expect(screen.getByRole('link', { name: expected.account })).toBeInTheDocument()
      expect(await screen.findByText(expected.empty)).toBeInTheDocument()
      expect(document.documentElement.lang).toBe(language)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )

  it('sends a computer with no session to the sign in page, with no message about a session ending', async () => {
    const { state } = stubSignedIn()
    state.signedIn = false
    const { router } = renderApp('/status')

    expect(await screen.findByRole('heading', { level: 1, name: 'Daxil ol' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/sign-in')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('Sessiyanın vaxtı bitdi')).toBeNull()
  })

  it('sends the person to the sign in page with "Your session has ended" when the API answers 401 after they signed in', async () => {
    const { state } = stubSignedIn()
    const { router, queryClient } = renderApp('/')
    await screen.findByRole('heading', { level: 1, name: 'Bu gün' })

    state.signedIn = false
    await queryClient.invalidateQueries({ queryKey: ['me'] })

    expect(await screen.findByText('Sessiyanın vaxtı bitdi')).toBeInTheDocument()
    expect(screen.getByText('Davam etmək üçün yenidən daxil olun.')).toBeInTheDocument()
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'))
    expect(queryClient.getQueryData(['me'])).toBeUndefined()
  })
})
