import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PhoneLookupResult } from '@vetora/contracts'
import { languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { axeOptions, meOf, problemAnswer, type Routes, renderApp, stubApi, violationsOf } from '../test-support'
import {
  booked,
  called,
  inLanguage,
  kamran,
  leyla,
  manager,
  me,
  opened,
  practicePath,
  receptionist,
  setup,
  types,
} from './schedule-test-support'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const words = {
  az: {
    title: 'Təqvim',
    label: 'Təqvim, 26 oktyabr, bazar ertəsi',
    reks: '10:00–10:15, Reks, Peyvənd · Quduzluq, Təsdiqlənməyib',
    mestan: '20:30–21:30, Mestan, Evə çağırış, Təsdiqlənib',
    drawer: 'Randevu',
    status: 'Təsdiqlənməyib',
    reschedule: 'Vaxtını dəyiş',
    save: 'Yadda saxla',
    date: 'Tarix',
    time: 'Vaxt',
    vetTaken: 'Bu vaxt həkim məşğuldur',
    ends: 'Bitmə vaxtı: 11:15',
    moved: 'Randevunun vaxtı dəyişdirildi',
  },
  ru: {
    title: 'Расписание',
    label: 'Расписание, Понедельник, 26 октября',
    reks: '10:00–10:15, Reks, Вакцинация · Quduzluq, Не подтверждена',
    mestan: '20:30–21:30, Mestan, Вызов на дом, Подтверждена',
    drawer: 'Запись',
    status: 'Не подтверждена',
    reschedule: 'Перенести',
    save: 'Сохранить',
    date: 'Дата',
    time: 'Время',
    vetTaken: 'В это время врач занят',
    ends: 'Окончание: 11:15',
    moved: 'Запись перенесена',
  },
  en: {
    title: 'Schedule',
    label: 'Schedule, Monday, 26 October',
    reks: '10:00–10:15, Reks, Vaccination · Quduzluq, Unconfirmed',
    mestan: '20:30–21:30, Mestan, House call, Confirmed',
    drawer: 'Appointment',
    status: 'Unconfirmed',
    reschedule: 'Reschedule',
    save: 'Save',
    date: 'Date',
    time: 'Time',
    vetTaken: 'The vet is busy at this time',
    ends: 'Ends at 11:15',
    moved: 'Appointment moved',
  },
} as const

const onePath = `${practicePath}/appointments/${booked.id}`

function stubSchedule(who = receptionist, routes: Routes = {}) {
  return stubApi(fetchMock, {
    'GET /api/me': () => Response.json(who),
    [`GET ${practicePath}/schedule/setup`]: () => Response.json(setup),
    [`GET ${practicePath}/appointments`]: () => Response.json({ appointments: [booked, called] }),
    [`GET ${onePath}`]: () => Response.json(opened(booked)),
    ...routes,
  })
}

/** A booking's refusal, naming the field it is about. */
const refusal = (field: string, code: string) =>
  Response.json(
    { type: 'about:blank', title: 'Refused', status: 409, errors: [{ path: [field], code, message: 'Refused' }] },
    { status: 409, headers: { 'content-type': 'application/problem+json' } },
  )

/** NBSP reads as a space here. */
const plain = (text: string | null) => (text ?? '').replaceAll('\u00a0', ' ')
const grid = (label: string) => screen.findByRole('group', { name: (name) => plain(name) === label })

describe('the Schedule and booking on it (#80, seam 3)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-26T06:20:00.000Z') })
    fetchMock.mockReset()
    localStorage.clear()
    setLanguage('az')
    dismissToast()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(languages)(
    'in %s: a day by vet, late ones too; an appointment opens, and is moved once its vet is free (RS-1, RS-2); axe finds no violation',
    async (language) => {
      let taken = true
      const asked = stubSchedule(inLanguage(receptionist, language), {
        [`PUT ${onePath}/plan`]: () => {
          if (!taken) return Response.json({ id: booked.id, version: 2 })
          taken = false
          return refusal('veterinarianId', 'taken')
        },
      })
      setLanguage(language)
      renderApp('/schedule')
      const expected = words[language]
      const user = userEvent.setup()

      const schedule = await grid(expected.label)
      const reks = within(within(schedule).getByRole('group', { name: /^Leyla/ })).getByRole('button')
      expect(plain(reks.getAttribute('aria-label'))).toBe(expected.reks)
      const mestan = within(within(schedule).getByRole('group', { name: /^Kamran/ })).getByRole('button')
      expect(plain(mestan.getAttribute('aria-label'))).toBe(expected.mestan)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await user.click(reks)
      const drawer = await screen.findByRole('dialog', { name: expected.drawer })
      expect(await within(drawer).findByText(expected.status)).toBeInTheDocument()
      expect(within(drawer).getByText('Ehtiyatlı olun')).toBeInTheDocument()
      expect(within(drawer).getByText('Dişləyir', { exact: false })).toBeInTheDocument()
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await user.click(within(drawer).getByRole('button', { name: expected.reschedule }))
      const form = await screen.findByRole('dialog', { name: expected.reschedule })
      const time = await within(form).findByRole('combobox', { name: expected.time })
      expect(time).toHaveValue('10:00')
      await user.clear(time)
      await user.type(time, '11')
      await user.tab()
      expect(within(form).getByText(expected.ends)).toBeInTheDocument()
      await user.click(within(form).getByRole('button', { name: expected.save }))
      expect(await within(form).findByText(expected.vetTaken)).toBeInTheDocument()
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await user.click(within(form).getByRole('button', { name: expected.save }))
      expect(await screen.findByText(expected.moved)).toBeInTheDocument()
      const plans = asked.filter(({ path }) => path === `${onePath}/plan`)
      expect(plans.at(-1)?.body).toEqual({
        typeId: types.vaccination.id,
        veterinarianId: leyla.id,
        day: '2026-10-26',
        time: '11:00',
        roomId: setup.rooms[0]?.id,
        reason: 'Quduzluq',
        notes: 'Ehtiyatlı olun',
      })
      const tags = fetchMock.mock.calls
        .map(([input]) => input as Request)
        .filter((request) => request.method === 'PUT')
        .map((request) => request.headers.get('if-match'))
      expect(tags).toEqual(['"1"', '"1"'])
    },
  )

  it('confirms, marks a no-show once its time has come, and asks before it cancels', async () => {
    let now = opened(booked)
    const asked = stubSchedule(receptionist, {
      [`GET ${onePath}`]: () => Response.json(now),
      [`POST ${onePath}/confirm`]: () => {
        now = { ...now, status: 'confirmed', version: 2 }
        return Response.json({ id: now.id, version: 2 })
      },
      [`POST ${onePath}/cancel`]: () => Response.json({ id: now.id, version: 3 }),
      [`POST ${onePath}/no-show`]: () => problemAnswer(409, 'The appointment has not begun yet'),
    })
    renderApp('/schedule')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /Reks/ }))
    const drawer = await screen.findByRole('dialog', { name: 'Randevu' })

    await user.click(await within(drawer).findByRole('button', { name: 'Təsdiqlə' }))
    expect(await screen.findByText('Randevu təsdiqləndi')).toBeInTheDocument()
    expect(await within(drawer).findByText('Təsdiqlənib')).toBeInTheDocument()
    expect(within(drawer).queryByRole('button', { name: 'Təsdiqlə' })).toBeNull()

    // A colleague was quicker: said, and read again.
    await user.click(within(drawer).getByRole('button', { name: 'Gəlmədi kimi qeyd et' }))
    expect(await within(drawer).findByText('Siz redaktə edərkən', { exact: false })).toBeInTheDocument()

    await user.click(within(drawer).getByRole('button', { name: 'Randevunu ləğv et' }))
    const question = await screen.findByRole('dialog', { name: 'Randevu ləğv edilsin?' })
    expect(asked.some(({ path }) => path === `${onePath}/cancel`)).toBe(false)
    await user.click(within(question).getByRole('button', { name: 'Randevunu ləğv et' }))
    expect(await screen.findByText('Randevu ləğv edildi')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('what is still to come is no no-show, and what is over can only be read', async () => {
    let now = opened({ ...booked, startsAt: '2026-10-26T07:00:00.000Z', endsAt: '2026-10-26T07:15:00.000Z' })
    stubSchedule(receptionist, { [`GET ${onePath}`]: () => Response.json(now) })
    renderApp('/schedule')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /Reks/ }))
    const drawer = await screen.findByRole('dialog', { name: 'Randevu' })
    expect(await within(drawer).findByRole('button', { name: 'Vaxtını dəyiş' })).toBeInTheDocument()
    expect(within(drawer).queryByRole('button', { name: 'Gəlmədi kimi qeyd et' })).toBeNull()
    expect(within(drawer).getByRole('button', { name: 'Gəlişi qeyd et' })).toBeInTheDocument()

    // Nobody is checked in for another day.
    now = opened({ ...booked, startsAt: '2026-10-27T07:00:00.000Z', endsAt: '2026-10-27T07:15:00.000Z' })
    await user.click(within(drawer).getByRole('button', { name: 'Bağla' }))
    await user.click(await screen.findByRole('button', { name: /Reks/ }))
    const later = await screen.findByRole('dialog', { name: 'Randevu' })
    await waitFor(() => expect(within(later).queryByRole('button', { name: 'Gəlişi qeyd et' })).toBeNull())
    expect(within(later).getByRole('button', { name: 'Vaxtını dəyiş' })).toBeInTheDocument()

    now = opened({ ...booked, status: 'completed' }, { visitId: '019a3f00-0000-7000-8000-0000000000f5' })
    await user.click(within(later).getByRole('button', { name: 'Bağla' }))
    await user.click(await screen.findByRole('button', { name: /Reks/ }))
    const over = await screen.findByRole('dialog', { name: 'Randevu' })
    expect(await within(over).findByRole('button', { name: 'Qəbulu aç' })).toBeInTheDocument()
    expect(within(over).queryByRole('button', { name: 'Vaxtını dəyiş' })).toBeNull()
    expect(within(over).queryByRole('button', { name: 'Randevunu ləğv et' })).toBeNull()
  })

  it('a week of one vet, the day before and the day after, each in the address', async () => {
    const reads: string[] = []
    stubSchedule(receptionist)
    const { router } = renderApp('/schedule')
    fetchMock.mock.calls.length = 0
    const user = userEvent.setup()
    await grid('Təqvim, 26 oktyabr, bazar ertəsi')

    await user.click(screen.getByRole('radio', { name: 'Həftə' }))
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Həkim' }), leyla.id)
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ day: '2026-10-26', view: 'week', vet: leyla.id }),
    )
    const monday = await screen.findByRole('group', { name: /^Bazar ertəsi/ })
    expect(within(monday).getByRole('button', { name: /Reks/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Mestan/ })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Növbəti həftə' }))
    await waitFor(() => {
      reads.push(...fetchMock.mock.calls.map(([input]) => new URL((input as Request).url).search))
      expect(reads).toContain('?from=2026-11-02&to=2026-11-08')
    })
    await user.click(screen.getByRole('button', { name: 'Bu gün' }))
    await waitFor(() => expect(router.state.location.search).toEqual({ view: 'week', vet: leyla.id }))
  })

  /** From a pressed time to the booking's form, with Reks found by phone; `answers` are what booking says, in turn. */
  async function chooseReks(answers: Response[]) {
    const asked = stubSchedule(receptionist, {
      [`GET ${practicePath}/species`]: () => Response.json({ species: [] }),
      [`POST ${practicePath}/clients/lookup`]: () =>
        Response.json({
          phone: '+994501234567',
          clients: [
            {
              ...booked.client,
              preferredLanguage: 'az',
              patients: [{ ...booked.patient, speciesId: booked.id, breedId: null, sex: 'male', lifeStatus: 'alive' }],
            },
          ],
        } satisfies PhoneLookupResult),
      [`GET ${practicePath}/appointments/*`]: () => Response.json(opened(booked)),
      [`PUT ${practicePath}/appointments/*`]: () => answers.shift() ?? problemAnswer(500, 'Internal server error'),
    })
    const { router } = renderApp(`/schedule/new?day=2026-10-27&time=09:00&vet=${kamran.id}`)
    const user = userEvent.setup()
    await user.type(await screen.findByRole('textbox', { name: 'Telefon' }), '0501234567')
    await user.click(screen.getByRole('button', { name: 'Axtar' }))
    await user.click(await screen.findByRole('button', { name: 'Seç: Reks' }))
    return { asked, router, user, form: await screen.findByRole('region', { name: 'Randevu' }) }
  }

  it('books a patient found by phone, saying which field is in the way, and returns to its day', async () => {
    const { asked, router, user, form } = await chooseReks([
      refusal('roomId', 'none_free'),
      Response.json({ id: booked.id, version: 1 }),
    ])
    const type = within(form).getByRole('combobox', { name: 'Randevu növü' })
    // Surgery is no longer offered.
    expect(
      within(type)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Seç', 'Peyvənd', 'Evə çağırış'])
    const book = screen.getByRole('button', { name: 'Randevu yarat' })
    await user.click(book)
    expect(await within(form).findByText('Randevu növünü seçin')).toBeInTheDocument()
    expect(asked.some(({ method }) => method === 'PUT')).toBe(false)

    await user.selectOptions(type, types.vaccination.id)
    // No time at all is not the time it was.
    const time = within(form).getByRole('combobox', { name: 'Vaxt' })
    await user.clear(time)
    await user.type(time, '9:75')
    await user.click(book)
    expect(await within(form).findByText('Vaxtı 09:30 kimi daxil edin')).toBeInTheDocument()
    expect(asked.some(({ method }) => method === 'PUT')).toBe(false)
    await user.clear(time)
    await user.type(time, '9:30')
    await user.click(book)
    expect(await within(form).findByText('Bu vaxt boş otaq yoxdur')).toBeInTheDocument()
    await user.click(book)

    await waitFor(() => expect(router.state.location.pathname).toBe('/schedule'))
    expect(router.state.location.search).toEqual({ day: '2026-10-27' })
    expect(await screen.findByText('Randevu yaradıldı')).toBeInTheDocument()
    const bookings = asked.filter(({ method }) => method === 'PUT')
    expect(new Set(bookings.map(({ path }) => path)).size).toBe(1)
    expect(bookings.at(-1)?.body).toEqual({
      clientId: booked.client.id,
      patientId: booked.patient.id,
      typeId: types.vaccination.id,
      veterinarianId: kamran.id,
      day: '2026-10-27',
      time: '09:30',
      roomId: null,
      reason: '',
      notes: '',
    })
  })

  it('opens what an earlier try booked, its answer lost, when another hour is asked for', async () => {
    const { user, form } = await chooseReks([
      problemAnswer(500, 'Internal server error'),
      problemAnswer(409, 'The id is another appointment'),
    ])
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Randevu növü' }), types.vaccination.id)
    await user.click(screen.getByRole('button', { name: 'Randevu yarat' }))
    expect(await screen.findByText('Dəyişiklikləri yadda saxlamaq mümkün olmadı')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Randevu yarat' }))
    expect(await screen.findByText('Bu randevu artıq yaradılıb')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Randevunu aç' }))
    const drawer = await screen.findByRole('dialog', { name: 'Randevu' })
    expect(await within(drawer).findByRole('button', { name: 'Vaxtını dəyiş' })).toBeInTheDocument()
  })

  it('says it could not be read, never an empty day; a groomer is sent home', async () => {
    let fails = true
    stubSchedule(receptionist, {
      [`GET ${practicePath}/appointments`]: () =>
        fails ? problemAnswer(500, 'Internal server error') : Response.json({ appointments: [booked] }),
    })
    renderApp('/schedule')
    expect(await screen.findByText('Səhifəni yükləmək mümkün olmadı')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: /^Leyla/ })).toBeNull()
    fails = false
    await userEvent.setup().click(screen.getByRole('button', { name: 'Yenidən cəhd et' }))
    expect(await screen.findByRole('button', { name: /Reks/ })).toBeInTheDocument()
  })

  it('a free day takes the focus, so the arrow keys scroll it', async () => {
    stubSchedule(receptionist, { [`GET ${practicePath}/appointments`]: () => Response.json({ appointments: [] }) })
    renderApp('/schedule')
    expect(await grid('Təqvim, 26 oktyabr, bazar ertəsi')).toHaveAttribute('tabindex', '0')
  })

  it.each(['/schedule', '/schedule/new', '/schedule/setup'])('sends a groomer home from %s', async (path) => {
    stubSchedule(meOf({ practice: { ...me.practice, roles: ['groomer'] } }))
    const { router } = renderApp(path)
    await screen.findByRole('heading', { level: 1, name: 'Bu gün' })
    expect(router.state.location.pathname).toBe('/')
    expect(screen.queryByRole('link', { name: 'Təqvim' })).toBeNull()
  })

  it('the manager alone sets up the rooms and types: a name already there is said beside it (RS-2)', async () => {
    const roomPath = `${practicePath}/schedule/rooms`
    const asked = stubSchedule(manager, {
      [`PUT ${roomPath}/*`]: (body) =>
        (body as { name: string }).name === '1' ? refusal('name', 'name_taken') : Response.json({ id: booked.id }),
      [`PUT ${practicePath}/schedule/types/*`]: () => Response.json({ id: types.vaccination.id }),
    })
    renderApp('/schedule')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Otaqlar və randevu növləri' }))
    expect(await screen.findByRole('table', { name: 'Otaqlar' })).toBeInTheDocument()
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

    await user.click(screen.getByRole('button', { name: 'Otaq əlavə et' }))
    const room = await screen.findByRole('dialog', { name: 'Otaq əlavə et' })
    const name = within(room).getByRole('textbox', { name: 'Ad və ya nömrə' })
    await user.type(name, '1')
    await user.click(within(room).getByRole('button', { name: 'Yadda saxla' }))
    expect(await within(room).findByText('Bu filialda belə otaq var')).toBeInTheDocument()
    await user.type(name, '2')
    await user.click(within(room).getByRole('button', { name: 'Yadda saxla' }))
    expect(await screen.findByText('Otaq yadda saxlanıldı')).toBeInTheDocument()
    expect(asked.filter(({ path }) => path.startsWith(roomPath)).at(-1)?.body).toEqual({ name: '12', active: true })

    await user.click(screen.getByRole('button', { name: 'Redaktə et: Peyvənd' }))
    const type = await screen.findByRole('dialog', { name: 'Peyvənd' })
    const minutes = within(type).getByRole('textbox', { name: 'Müddət, dəq' })
    await user.clear(minutes)
    await user.type(minutes, '17')
    await user.click(within(type).getByRole('button', { name: 'Yadda saxla' }))
    expect(await within(type).findByText('Müddəti dəqiqə ilə daxil edin', { exact: false })).toBeInTheDocument()
    await user.clear(minutes)
    await user.type(minutes, '20')
    await user.click(within(type).getByRole('button', { name: 'Yadda saxla' }))
    expect(await screen.findByText('Randevu növü yadda saxlanıldı')).toBeInTheDocument()
    expect(
      asked.find(({ path }) => path.includes('/schedule/types/') && path.endsWith(types.vaccination.id))?.body,
    ).toEqual({
      durationMinutes: 20,
      needsRoom: true,
      active: true,
    })
    // A house call takes no room, so it is not asked.
    await user.click(screen.getByRole('button', { name: 'Redaktə et: Evə çağırış' }))
    const house = await screen.findByRole('dialog', { name: 'Evə çağırış' })
    expect(within(house).queryByRole('switch', { name: 'Otaq tələb olunur' })).toBeNull()
  })
})
