import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { NewStaffMember, StaffChange, StaffMember } from '@vetora/contracts'
import { languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { i18next, setLanguage } from '../i18n'
import { axeOptions, meOf, problemAnswer, quietSchedule, renderApp, stubApi, violationsOf } from '../test-support'

/** The staff and their logins (#102; spec #100, stories 3 to 6; ADR 0020), seam 4. */

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const me = meOf({ practice: { ...meOf().practice, roles: ['manager', 'veterinarian'] }, twoFactor: true })
const memberOf = (overrides: Partial<StaffMember>): StaffMember => ({
  id: me.id,
  handle: 'dr.leyla',
  displayName: 'Leyla Həsənova',
  roles: ['manager', 'veterinarian'],
  active: true,
  lockedUntil: null,
  temporaryPassword: false,
  twoFactor: true,
  hasPin: false,
  version: 1,
  ...overrides,
})
const aysel = memberOf({
  id: '019a3f00-0000-7000-8000-00000000d15c',
  handle: 'aysel',
  displayName: 'Aysel Quliyeva',
  roles: ['receptionist'],
  twoFactor: false,
  hasPin: true,
  version: 4,
})
const gone = memberOf({
  id: '019a3f00-0000-7000-8000-00000000d15d',
  handle: 'anar',
  displayName: 'Anar Əliyev',
  roles: ['assistant'],
  twoFactor: false,
  active: false,
})
const path = `/api/p/${me.practice.id}/staff`

function stubStaff({ person = me, staff = [memberOf({}), aysel, gone] } = {}) {
  const state = { staff, stale: false }
  const change = (id: string, to: Partial<StaffMember>) => {
    state.staff = state.staff.map((one) => (one.id === id ? { ...one, ...to, version: one.version + 1 } : one))
  }
  const asked = stubApi(fetchMock, {
    ...quietSchedule(person),
    'GET /api/me': () => Response.json(person),
    [`GET ${path}`]: () => Response.json({ staff: state.staff }),
    [`PUT ${path}/${aysel.id}/details`]: (body) => {
      if (state.stale) return problemAnswer(412, 'Changed since')
      change(aysel.id, body as StaffChange)
      return new Response(null, { status: 204 })
    },
    [`POST ${path}/${aysel.id}/password`]: () => Response.json({ password: 'kqzm-7tvw-x3np' }),
    [`POST ${path}/${aysel.id}/login`]: (body) => {
      const { act } = body as { act: string }
      if (act === 'close' || act === 'open') change(aysel.id, { active: act === 'open' })
      if (act === 'unlock') change(aysel.id, { lockedUntil: null })
      return new Response(null, { status: 204 })
    },
    [`PUT ${path}/*`]: (body) => {
      const { handle } = body as NewStaffMember
      if (handle === 'lost') return problemAnswer(409, 'Already added')
      return handle === 'aysel' ? problemAnswer(409, 'Username taken') : Response.json({ password: 'hw4c-9rjt-m2xd' })
    },
  })
  return { state, asked }
}

const drawerOf = async (name: string) => {
  await userEvent.setup().click(await screen.findByRole('button', { name: `Redaktə et: ${name}` }))
  return within(await screen.findByRole('dialog', { name }))
}

describe('the staff under Settings (#102, seam 4)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    dismissToast()
    setLanguage('az')
  })

  it('lists everybody with a login, open ones first by name, with how they sign in and what is in the way (story 4)', async () => {
    stubStaff({ staff: [gone, memberOf({}), { ...aysel, lockedUntil: '2026-12-27T10:15:00Z' }] })
    renderApp('/')
    await userEvent.setup().click(await screen.findByRole('link', { name: 'Ayarlar' }))
    await userEvent.setup().click(await screen.findByRole('tab', { name: 'Əməkdaşlar' }))

    const [, ...rows] = within(await screen.findByRole('table')).getAllByRole('row')
    expect(
      rows.map((row) =>
        within(row)
          .getAllByRole('cell')
          .map((cell) => cell.textContent)
          .slice(0, 5),
      ),
    ).toEqual([
      ['Aysel Quliyeva', 'aysel', 'Administrator', 'Şifrə, PIN kod', 'Bloklanıb'],
      ['Leyla Həsənova', 'dr.leyla', 'Rəhbər, Baytar həkim', 'Şifrə və kod', 'Açıqdır'],
      ['Anar Əliyev', 'anar', 'Həkim köməkçisi', 'Şifrə', 'Bağlıdır'],
    ])
  })

  it('adds a colleague, refusing a username that is taken, and shows their first password once (story 4)', async () => {
    const { asked } = stubStaff()
    renderApp('/settings/staff')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Əməkdaş əlavə et' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Əməkdaş əlavə et' }))

    await user.click(dialog.getByRole('button', { name: 'Əlavə et' }))
    expect(await dialog.findByText('Ən azı bir rol seçin')).toBeInTheDocument()
    await user.type(dialog.getByLabelText(/Ad və soyad/), 'Nigar Məmmədova')
    await user.type(dialog.getByLabelText(/İstifadəçi adı/), 'aysel')
    await user.click(dialog.getByRole('checkbox', { name: 'Administrator' }))
    await user.click(dialog.getByRole('checkbox', { name: 'Həkim köməkçisi' }))
    await user.click(dialog.getByRole('button', { name: 'Əlavə et' }))
    expect(await dialog.findByText('Bu istifadəçi adı klinikada artıq var')).toBeInTheDocument()
    await user.clear(dialog.getByLabelText(/İstifadəçi adı/))
    await user.type(dialog.getByLabelText(/İstifadəçi adı/), 'nigar')
    await user.click(dialog.getByRole('button', { name: 'Əlavə et' }))

    const shown = within(await screen.findByRole('dialog', { name: 'Nigar Məmmədova üçün şifrə' }))
    expect(shown.getByText('hw4c-9rjt-m2xd')).toBeInTheDocument()
    expect(shown.getByText('alfa')).toBeInTheDocument()
    const sent = asked.filter(({ method, path }) => method === 'PUT' && path.includes('/staff/'))
    expect(sent.at(-1)?.body).toEqual({
      displayName: 'Nigar Məmmədova',
      handle: 'nigar',
      roles: ['assistant', 'receptionist'],
    })
    // One dialog, one login: trying again never makes a second.
    expect(new Set(sent.map(({ path }) => path)).size).toBe(1)
    await user.click(shown.getByRole('button', { name: 'Hazırdır' }))
    expect(screen.queryByText('hw4c-9rjt-m2xd')).toBeNull()
  })

  it('says that an earlier try was saved when its answer was lost and the details were changed since', async () => {
    const { asked } = stubStaff()
    renderApp('/settings/staff')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Əməkdaş əlavə et' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Əməkdaş əlavə et' }))
    await user.type(dialog.getByLabelText(/Ad və soyad/), 'Nigar Məmmədova')
    await user.type(dialog.getByLabelText(/İstifadəçi adı/), 'lost')
    await user.click(dialog.getByRole('checkbox', { name: 'Administrator' }))
    await user.click(dialog.getByRole('button', { name: 'Əlavə et' }))
    expect(await dialog.findByText('Əvvəlki cəhd yadda saxlanılıb')).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Əlavə et' }))
    await waitFor(() => expect(asked.filter(({ method }) => method === 'PUT')).toHaveLength(2))
    const [first, second] = asked.filter(({ method }) => method === 'PUT').map(({ path }) => path)
    expect(first).not.toBe(second)
  })

  it('takes a lost phone’s app off a login after asking (story 6)', async () => {
    const { asked } = stubStaff({ staff: [memberOf({}), { ...aysel, twoFactor: true }] })
    renderApp('/settings/staff')
    const drawer = await drawerOf('Aysel Quliyeva')
    const user = userEvent.setup()
    const words = i18next.t('staff.acts.removeApp')
    await user.click(drawer.getByRole('button', { name: words }))
    const asking = within(await screen.findByRole('dialog', { name: words }))
    expect(asking.getByText(i18next.t('staff.confirm.removeApp'))).toBeInTheDocument()
    await user.click(asking.getByRole('button', { name: words }))
    await waitFor(() => expect(asked.at(-1)?.method).toBe('GET'))
    expect(asked.find(({ method }) => method === 'POST')?.body).toEqual({ act: 'removeApp' })
  })

  it('changes a name and roles, and says when a colleague changed them meanwhile (story 5)', async () => {
    const { state, asked } = stubStaff()
    renderApp('/settings/staff')
    const drawer = await drawerOf('Aysel Quliyeva')
    const user = userEvent.setup()
    await user.click(drawer.getByRole('checkbox', { name: 'Həkim köməkçisi' }))
    state.stale = true
    await user.click(drawer.getByRole('button', { name: 'Yadda saxla' }))
    expect(await drawer.findByText(i18next.t('error.conflict.title'))).toBeInTheDocument()
    state.stale = false
    await user.click(drawer.getByRole('button', { name: i18next.t('error.conflict.button') }))
    expect(drawer.getByRole('checkbox', { name: 'Həkim köməkçisi' })).not.toBeChecked()
    await user.click(drawer.getByRole('checkbox', { name: 'Həkim köməkçisi' }))
    await user.click(drawer.getByRole('button', { name: 'Yadda saxla' }))

    expect(await screen.findByText('Əməkdaş yadda saxlanıldı')).toBeInTheDocument()
    expect(asked.findLast(({ method }) => method === 'PUT')?.body).toEqual({
      displayName: 'Aysel Quliyeva',
      roles: ['assistant', 'receptionist'],
    })
  })

  it('closes a login after asking, opens it again, and makes a new password (story 6)', async () => {
    const { asked } = stubStaff()
    renderApp('/settings/staff')
    const drawer = await drawerOf('Aysel Quliyeva')
    const user = userEvent.setup()
    const confirm = async (act: string) => {
      await user.click(drawer.getByRole('button', { name: act }))
      await user.click(within(await screen.findByRole('dialog', { name: act })).getByRole('button', { name: act }))
    }

    await confirm('Girişi bağla')
    expect(await drawer.findByText('Bağlıdır')).toBeInTheDocument()
    await user.click(drawer.getByRole('button', { name: 'Girişi aç' }))
    expect(await drawer.findByText('Açıqdır')).toBeInTheDocument()
    await confirm('Yeni şifrə yarat')
    expect(await screen.findByText('kqzm-7tvw-x3np')).toBeInTheDocument()
    expect(asked.filter(({ path }) => path.endsWith('/login')).map(({ body }) => body)).toEqual([
      { act: 'close' },
      { act: 'open' },
    ])
  })

  it('frees a locked login', async () => {
    stubStaff({ staff: [{ ...aysel, lockedUntil: '2026-12-27T10:15:00Z' }] })
    renderApp('/settings/staff')
    const drawer = await drawerOf('Aysel Quliyeva')
    expect(drawer.getByText(/14:15/)).toBeInTheDocument()
    await userEvent.setup().click(drawer.getByRole('button', { name: 'Bloku götür' }))
    expect(await drawer.findByText('Açıqdır')).toBeInTheDocument()
  })

  it('keeps a manager from closing their own login or giving up the role', async () => {
    stubStaff()
    renderApp('/settings/staff')
    const drawer = await drawerOf('Leyla Həsənova')
    expect(drawer.getByRole('checkbox', { name: 'Rəhbər' })).toBeDisabled()
    expect(drawer.getByText('Öz girişinizi profilinizdə dəyişirsiniz.')).toBeInTheDocument()
    expect(drawer.queryByRole('button', { name: 'Girişi bağla' })).toBeNull()
  })

  it('is no place of anybody else’s', async () => {
    stubStaff({ person: meOf() })
    const { router } = renderApp('/settings/staff')
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(screen.queryByRole('link', { name: 'Ayarlar' })).toBeNull()
  })

  it.each(languages)('has no axe violations in %s', async (language) => {
    stubStaff({ person: { ...me, language } })
    renderApp('/settings/staff')
    await screen.findByRole('table')
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    const edit = screen.getAllByRole('button').find((button) => button.getAttribute('aria-label')?.includes('Aysel'))
    if (edit) await userEvent.setup().click(edit)
    await screen.findByRole('dialog')
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  })
})
