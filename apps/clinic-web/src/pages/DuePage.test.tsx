import { screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import type { DueList, DueMark, NewAppointment, ScheduleSetup, StaffRole } from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { dismissToast, formatDate } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { i18next, setLanguage } from '../i18n'
import {
  type Answer,
  axeOptions,
  meOf,
  problemAnswer,
  quietSchedule,
  renderApp,
  stubApi,
  violationsOf,
} from '../test-support'
import { daysAfter, practiceToday } from '../time'
import { aysel, recordOf } from './patient-test-support'

/**
 * The due list (#93; spec #90, stories 7 to 9), seam 3: who is overdue and due soon with their phone and what was done
 * about each, in each language; the outcome of a call recorded, the phone copied, and an appointment booked from it.
 */

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const me = meOf()
const reks = recordOf()
const practicePath = `/api/p/${me.practice.id}`
const today = practiceToday(me.practice.timeZone)
const idOf = (end: string) => `019a3f00-0000-7000-8000-000000000${end}`
const t = (key: string) => i18next.t(key as 'action.save')

type Item = DueList['items'][number]
const rabies = { id: idOf('d01'), kind: 'vaccine' as const, name: { az: 'Quduzluq', ru: 'Бешенство', en: 'Rabies' } }
const item = (end: string, over: Partial<Item>): Item => ({
  id: idOf(end),
  version: 2,
  protocol: rabies,
  recheck: null,
  dueOn: today,
  status: 'due',
  handled: null,
  appointment: null,
  patient: { id: reks.id, name: 'Reks', species: reks.species },
  client: aysel,
  ...over,
})
const desk = { id: me.id, displayName: 'Nigar Əliyeva' }
const overdue = item('f01', { dueOn: daysAfter(today, -14) })
const contacted = item('f02', {
  protocol: null,
  recheck: { visitId: idOf('e01'), reason: 'Tikişlər' },
  dueOn: daysAfter(today, 3),
  status: 'contacted',
  handled: { by: desk, at: '2026-12-20T06:00:00.000Z', note: 'Sabah zəng edəcək' },
  patient: { id: idOf('e02'), name: 'Mestan', species: { az: 'Pişik', ru: 'Кошка', en: 'Cat' } },
  client: { ...aysel, id: idOf('c02'), firstName: 'Tural', phone: null },
})
const booked = item('f03', {
  status: 'booked',
  handled: { by: desk, at: '2026-12-20T06:00:00.000Z', note: null },
  appointment: { id: idOf('a01'), startsAt: '2027-01-05T06:30:00.000Z' },
  dueOn: daysAfter(today, 20),
})

type Opened = { role?: StaffRole; items?: () => Answer; mark?: () => Answer; book?: () => Answer }
async function opened(language: Language, { role = 'receptionist', items, mark, book }: Opened = {}) {
  setLanguage(language)
  const who = meOf({ language, practice: { ...me.practice, roles: [role] } })
  const asked = stubApi(fetchMock, {
    'GET /api/me': () => Response.json(who),
    ...quietSchedule(me),
    [`GET ${practicePath}/schedule/setup`]: () =>
      Response.json({
        veterinarians: [{ id: me.id, displayName: me.displayName }],
        rooms: [],
        types: [
          {
            id: idOf('b01'),
            name: { az: 'Peyvənd', ru: 'Вакцинация', en: 'Vaccination' },
            category: 2,
            houseCall: false,
            durationMinutes: 15,
            needsRoom: false,
            active: true,
          },
        ],
      } satisfies ScheduleSetup),
    [`GET ${practicePath}/due`]: items ?? (() => Response.json({ items: [overdue, contacted, booked] })),
    [`PUT ${practicePath}/due/${overdue.id}`]: mark ?? (() => Response.json({ id: overdue.id, version: 3 })),
    [`GET ${practicePath}/patients/${reks.id}`]: () => Response.json(reks),
    [`GET ${practicePath}/patients/${reks.id}/preventive`]: () => {
      const { patient: _patient, client: _client, ...due } = overdue
      return Response.json({ records: [], due: [due], protocols: [] })
    },
    [`PUT ${practicePath}/appointments/*`]: book ?? (() => Response.json({ id: idOf('a02'), version: 1 })),
  })
  const { router } = renderApp('/due')
  await screen.findByRole('heading', { level: 1, name: t('due.title') })
  return { asked, router, user: userEvent.setup() }
}
const rows = async () =>
  within(await screen.findByRole('table', { name: t('due.title') }))
    .getAllByRole('row')
    .slice(1)
const press = (user: UserEvent, key: string, what = '') =>
  user.click(screen.getByRole('button', { name: what ? `${t(key)}: ${what}` : t(key) }))
const lists = () =>
  fetchMock.mock.calls.map(([input]) => new URL((input as Request).url)).filter(({ pathname }) => /due$/.test(pathname))

describe('the due list (#93, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    dismissToast()
  })

  it.each(languages)(
    '%s: who is due, with whom to call and what was done about it; axe finds no violation',
    async (language) => {
      await opened(language)
      const [first, second, third] = await rows()
      for (const text of [
        'Reks',
        reks.species[language],
        rabies.name[language],
        formatDate(overdue.dueOn).replaceAll('\u00a0', ' '),
        'Məmmədova Aysel',
        t('due.status.due'),
      ]) {
        expect(first).toHaveTextContent(text as string)
      }
      expect(first).toHaveTextContent('+994 50 123 45 67')
      expect(within(first as HTMLElement).getAllByRole('button')).toHaveLength(3)
      for (const text of [
        'Mestan',
        t('recheck.title'),
        'Tikişlər',
        t('due.status.contacted'),
        'Nigar Əliyeva',
        'Sabah zəng edəcək',
      ]) {
        expect(second).toHaveTextContent(text)
      }
      // Nobody without a phone has one to copy; one booked is the appointment's to change.
      expect(within(second as HTMLElement).getAllByRole('button')).toHaveLength(2)
      expect(third).toHaveTextContent(t('due.status.booked'))
      expect(within(third as HTMLElement).getByRole('link', { name: /10:30$/ })).toHaveAttribute(
        'href',
        '/schedule?day=2027-01-05',
      )
      expect(within(third as HTMLElement).getAllByRole('button')).toHaveLength(1)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      await press(userEvent.setup(), 'due.record', `Reks, ${rabies.name[language]}`)
      await screen.findByRole('dialog', { name: t('due.record') })
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )

  it('one whose appointment fell through says it is still due, and who had booked it', async () => {
    await opened('en', { items: () => Response.json({ items: [{ ...overdue, handled: contacted.handled }] }) })
    const [row] = await rows()
    expect(row).toHaveTextContent('Still due')
    expect(row).toHaveTextContent('Nigar Əliyeva')
    expect(within(row as HTMLElement).getAllByRole('button')).toHaveLength(3)
  })

  it('looks three months back and a month ahead, or a year back', async () => {
    const { user } = await opened('en')
    await rows()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Overdue' }), 'Up to 1 year')
    await waitFor(() => expect(lists()).toHaveLength(2))
    expect(lists().map(({ search }) => search)).toEqual(
      [90, 365].map((back) => `?from=${daysAfter(today, -back)}&until=${daysAfter(today, 30)}`),
    )
  })

  it('what came of a call is recorded against the item as it was read, and the list asked for again', async () => {
    let items = [overdue]
    const { user, asked } = await opened('en', { items: () => Response.json({ items }) })
    await rows()
    await press(user, 'due.record', 'Reks, Rabies')
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByRole('radio', { name: 'Contacted' })).toBeChecked()
    await user.click(dialog.getByRole('radio', { name: 'Declined' }))
    await user.type(dialog.getByRole('textbox', { name: 'Note' }), 'Moved to Ganja')
    items = []
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Outcome recorded')).toBeInTheDocument()
    expect(await screen.findByText('Nothing is due')).toBeInTheDocument()
    expect(asked.find(({ method }) => method === 'PUT')?.body).toEqual({
      status: 'declined',
      note: 'Moved to Ganja',
    } satisfies DueMark)
    const sent = fetchMock.mock.calls.map(([input]) => input as Request).find(({ method }) => method === 'PUT')
    expect(sent?.headers.get('if-match')).toBe('"2"')
  })

  it('a colleague’s call first is said, and the list read again', async () => {
    let items = [overdue]
    const { user } = await opened('en', {
      items: () => Response.json({ items }),
      mark: () => problemAnswer(412, 'It changed since it was read'),
    })
    await rows()
    await press(user, 'due.record', 'Reks, Rabies')
    await press(user, 'action.save')
    items = [{ ...overdue, version: 3, status: 'contacted', handled: contacted.handled }]
    await user.click(await screen.findByRole('button', { name: 'Refresh' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(async () => expect((await rows())[0]).toHaveTextContent('Sabah zəng edəcək'))
    // What was noted is there to add to.
    await press(user, 'due.record', 'Reks, Rabies')
    expect(await screen.findByRole('textbox', { name: 'Note' })).toHaveValue('Sabah zəng edəcək')
  })

  it('the phone is copied, or it is said that it was not', async () => {
    const { user } = await opened('en')
    await rows()
    const copy = () => user.click(screen.getAllByRole('button', { name: /^Copy phone number/ })[0] as HTMLElement)
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValueOnce()
    await copy()
    expect(await screen.findByText('Phone number copied')).toBeInTheDocument()
    expect(write.mock.calls[0]?.[0].replaceAll(/\D/g, '')).toBe('994501234567')
    write.mockRejectedValueOnce(new Error('denied'))
    await copy()
    expect(await screen.findByText('Phone number not copied')).toBeInTheDocument()
  })

  it('booked by a colleague meanwhile, it is not booked twice, and what was filled in stays', async () => {
    const book = () =>
      Response.json(
        { title: 'x', status: 409, errors: [{ path: ['dueItemId'], code: 'booked', message: 'x' }] },
        { status: 409 },
      )
    const { user } = await opened('en', { book })
    await rows()
    await press(user, 'appointment.book', 'Reks, Rabies')
    const type = await screen.findByRole('combobox', { name: new RegExp(`^${t('appointment.type')}`) })
    await user.selectOptions(type, 'Vaccination')
    const time = screen.getByRole('combobox', { name: new RegExp(`^${t('appointment.time')}`) })
    await user.type(time, '10:00{Tab}')
    await press(user, 'appointment.book')
    expect(await screen.findByText(t('error.dueBooked.title'))).toBeInTheDocument()
    expect(time).toHaveValue('10:00')
  })

  it('an appointment is booked for what is due, its reason said already, and the list is there again', async () => {
    const { user, asked, router } = await opened('en')
    await rows()
    await press(user, 'appointment.book', 'Reks, Rabies')
    expect(await screen.findByRole('heading', { level: 1, name: 'New appointment' })).toBeInTheDocument()
    expect(router.state.location.search).toEqual({ patient: reks.id, due: overdue.id, day: today })
    expect(
      await screen.findByRole('textbox', { name: new RegExp(`^${t('visit.section.reasonForVisit')}`) }),
    ).toHaveValue('Rabies')
    await user.selectOptions(
      screen.getByRole('combobox', { name: new RegExp(`^${t('appointment.type')}`) }),
      'Vaccination',
    )
    await user.type(screen.getByRole('combobox', { name: new RegExp(`^${t('appointment.time')}`) }), '10:00{Tab}')
    await press(user, 'appointment.book')
    expect(await screen.findByText('Appointment booked')).toBeInTheDocument()
    expect(asked.find(({ method }) => method === 'PUT')?.body).toMatchObject({
      patientId: reks.id,
      clientId: aysel.id,
      reason: 'Rabies',
      day: today,
      dueItemId: overdue.id,
    } satisfies Partial<NewAppointment>)
    expect(router.state.location.pathname).toBe('/due')
  })

  it('the protocols are a step away for a vet, and the way back leads here', async () => {
    const { user, router } = await opened('en', { role: 'veterinarian' })
    await press(user, 'protocol.title')
    await screen.findByRole('heading', { level: 1, name: 'Vaccination protocols' })
    await user.click(within(screen.getByRole('main')).getByRole('link', { name: 'Due list' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/due'))
  })

  it('unread, it is asked for again', async () => {
    let there = false
    const { user } = await opened('en', { items: () => (there ? Response.json({ items: [] }) : 'offline') })
    const again = await screen.findByRole('button', { name: 'Try again' })
    there = true
    await user.click(again)
    expect(await screen.findByText('Nothing is due')).toBeInTheDocument()
  })
})
