import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { VisitsToday } from '@vetora/contracts'
import { languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { FakeEventSource } from '../fake-event-source'
import { setLanguage } from '../i18n'
import {
  type Answer,
  type Asked,
  axeOptions,
  meOf,
  problemAnswer,
  quietSchedule,
  type Routes,
  renderApp,
  stubApi,
  violationsOf,
} from '../test-support'
import { booked, called, inLanguage, me, practicePath, receptionist, waiting } from './schedule-test-support'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const visitsPath = `/api/p/${me.practice.id}/visits`
const leyla = { id: me.id, displayName: 'Leyla Həsənova' }

/**
 * Five visits, newest first: two completed at 10:30 and 10:00 whose invoices are paid and partly paid (#26), a draft
 * at 09:40 with no invoice yet, a draft at 09:05 with a draft invoice (#25), and one completed at 00:30 in Baku (20:30
 * UTC the day before) with its invoice issued and unpaid.
 */
const today: VisitsToday = {
  day: '2026-10-27',
  visits: [
    {
      id: '019a3f00-0000-7000-8000-0000000000f5',
      status: 'finalised',
      startedAt: '2026-10-27T06:30:00.000Z',
      patient: { id: '019a3f00-0000-7000-8000-0000000000e5', name: 'Mestan' },
      client: {
        id: '019a3f00-0000-7000-8000-00000000c1e3',
        firstName: 'Nərmin',
        lastName: 'Qasımova',
        patronymic: null,
      },
      veterinarian: leyla,
      invoice: 'paid',
    },
    {
      id: '019a3f00-0000-7000-8000-0000000000f4',
      status: 'finalised',
      startedAt: '2026-10-27T06:00:00.000Z',
      patient: { id: '019a3f00-0000-7000-8000-0000000000e4', name: 'Toplan' },
      client: {
        id: '019a3f00-0000-7000-8000-00000000c1e3',
        firstName: 'Nərmin',
        lastName: 'Qasımova',
        patronymic: null,
      },
      veterinarian: leyla,
      invoice: 'partly_paid',
    },
    {
      id: '019a3f00-0000-7000-8000-0000000000f3',
      status: 'draft',
      startedAt: '2026-10-27T05:40:00.000Z',
      patient: { id: '019a3f00-0000-7000-8000-0000000000e3', name: 'Pambıq' },
      client: { id: '019a3f00-0000-7000-8000-00000000c1e2', firstName: 'Rəşad', lastName: 'Əliyev', patronymic: null },
      veterinarian: leyla,
      invoice: 'none',
    },
    {
      id: '019a3f00-0000-7000-8000-0000000000f2',
      status: 'draft',
      startedAt: '2026-10-27T05:05:00.000Z',
      patient: { id: '019a3f00-0000-7000-8000-0000000000e2', name: 'Bəbir' },
      client: { id: '019a3f00-0000-7000-8000-00000000c1e2', firstName: 'Rəşad', lastName: 'Əliyev', patronymic: null },
      veterinarian: leyla,
      invoice: 'draft',
    },
    {
      id: '019a3f00-0000-7000-8000-0000000000f1',
      status: 'finalised',
      startedAt: '2026-10-26T20:30:00.000Z',
      patient: { id: '019a3f00-0000-7000-8000-0000000000e1', name: 'Şəkər' },
      client: {
        id: '019a3f00-0000-7000-8000-00000000c1e1',
        firstName: 'Aysel',
        lastName: 'Məmmədova',
        patronymic: null,
      },
      veterinarian: leyla,
      invoice: 'unpaid',
    },
  ],
}

const words = {
  az: {
    title: 'Bugünkü qəbullar',
    columns: ['Vaxt', 'Pasiyent', 'Müştəri', 'Həkim', 'Status', 'Hesab-faktura'],
    draft: 'Qaralama',
    completed: 'Tamamlanıb',
    unpaid: 'Ödənilməyib',
    partlyPaid: 'Qismən ödənilib',
    paid: 'Ödənilib',
    empty: 'Bu gün qəbul yoxdur',
    failed: 'Səhifəni yükləmək mümkün olmadı',
    retry: 'Yenidən cəhd et',
  },
  ru: {
    title: 'Приёмы сегодня',
    columns: ['Время', 'Пациент', 'Клиент', 'Врач', 'Статус', 'Счёт'],
    draft: 'Черновик',
    completed: 'Завершён',
    unpaid: 'Не оплачен',
    partlyPaid: 'Оплачен частично',
    paid: 'Оплачен',
    empty: 'Сегодня приёмов нет',
    failed: 'Не удалось загрузить страницу',
    retry: 'Повторить',
  },
  en: {
    title: 'Visits today',
    columns: ['Time', 'Patient', 'Client', 'Vet', 'Status', 'Invoice'],
    draft: 'Draft',
    completed: 'Completed',
    unpaid: 'Unpaid',
    partlyPaid: 'Partly paid',
    paid: 'Paid',
    empty: 'No visits today',
    failed: 'This page could not be loaded',
    retry: 'Try again',
  },
} as const

function stubVisits(answer: () => Answer, who = me) {
  return stubApi(fetchMock, {
    'GET /api/me': () => Response.json(who),
    ...quietSchedule(who),
    [`GET ${visitsPath}`]: answer,
  })
}

describe("Visits today: the day's visits at the location (#22, seam 3)", () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    setLanguage('az')
  })

  it.each(languages)(
    "in %s: lists each visit with its time in the practice clock, patient, client, vet, state and its invoice's state (none, draft, unpaid, partly paid, paid), newest first; axe finds no violation",
    async (language) => {
      stubVisits(() => Response.json(today), meOf({ language }))
      setLanguage(language)
      renderApp('/')
      const expected = words[language]

      const table = await screen.findByRole('table', { name: expected.title })
      expect(
        within(table)
          .getAllByRole('columnheader')
          .map((cell) => cell.textContent),
      ).toEqual(expected.columns)
      const rows = within(table)
        .getAllByRole('row')
        .slice(1)
        .map((row) =>
          within(row)
            .getAllByRole('cell')
            .map((cell) => cell.textContent),
        )
      expect(rows).toEqual([
        ['10:30', 'Mestan', 'Qasımova Nərmin', 'Leyla Həsənova', expected.completed, expected.paid],
        ['10:00', 'Toplan', 'Qasımova Nərmin', 'Leyla Həsənova', expected.completed, expected.partlyPaid],
        ['09:40', 'Pambıq', 'Əliyev Rəşad', 'Leyla Həsənova', expected.draft, ''],
        ['09:05', 'Bəbir', 'Əliyev Rəşad', 'Leyla Həsənova', expected.draft, expected.draft],
        ['00:30', 'Şəkər', 'Məmmədova Aysel', 'Leyla Həsənova', expected.completed, expected.unpaid],
      ])
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )

  it('opens a visit from its row, and asks for the list at the default location', async () => {
    stubApi(fetchMock, {
      'GET /api/me': () => Response.json(me),
      ...quietSchedule(me),
      [`GET ${visitsPath}`]: () => Response.json(today),
      [`GET ${visitsPath}/019a3f00-0000-7000-8000-0000000000f2`]: () => problemAnswer(500, 'Internal server error'),
    })
    const { router } = renderApp('/')

    await userEvent.setup().click(await screen.findByRole('cell', { name: 'Bəbir' }))

    await waitFor(() => expect(router.state.location.pathname).toBe('/visits/019a3f00-0000-7000-8000-0000000000f2'))
    const asked = fetchMock.mock.calls
      .map(([input]) => input)
      .find((input): input is Request => input instanceof Request && new URL(input.url).pathname === visitsPath)
    expect(asked?.headers.get('vetora-location')).toBe(me.locations[0]?.id)
  })

  it('shows the empty state when the day has no visits, and the frame while the list loads', async () => {
    let answer: (value: Response) => void = () => {}
    stubVisits(() => new Promise<Response>((resolve) => (answer = resolve)) as unknown as Response)
    renderApp('/')

    const region = await screen.findByRole('region', { name: 'Bugünkü qəbullar' })
    const busy = region.querySelector('[aria-busy="true"]')
    expect(busy).not.toBeNull()
    answer(Response.json({ day: '2026-10-27', visits: [] }))

    expect(await within(region).findByText('Bu gün qəbul yoxdur')).toBeInTheDocument()
    expect(busy).not.toHaveAttribute('aria-busy')
  })

  it('says the list could not be loaded, never an empty list, and Try again asks again', async () => {
    let calls = 0
    stubVisits(() => (++calls === 1 ? problemAnswer(500, 'Internal server error') : Response.json(today)))
    renderApp('/')

    expect(await screen.findByText('Səhifəni yükləmək mümkün olmadı')).toBeInTheDocument()
    expect(screen.queryByText('Bu gün qəbul yoxdur')).toBeNull()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Yenidən cəhd et' }))

    expect(await screen.findByRole('cell', { name: 'Şəkər' })).toBeInTheDocument()
  })
})

const queueWords = {
  az: {
    queue: 'Növbə',
    emergency: [
      '10:0515 dəq gözləyir',
      'Pambıq Təcili Davranış: DişləyirMəmmədova AyselMaşın vurub',
      'İstənilən həkim',
    ],
    reks: ['09:5030 dəq gözləyir', 'Reks · 12,4 kq Məmmədova Aysel10:00 Peyvənd · Quduzluq', 'Leyla Həsənova'],
    expected: 'Gözlənilən randevular',
    start: 'Qəbulu başlat',
  },
  ru: {
    queue: 'Очередь',
    emergency: ['10:05ожидает 15 мин', 'Pambıq Экстренный Поведение: DişləyirMəmmədova AyselMaşın vurub', 'Любой врач'],
    reks: ['09:50ожидает 30 мин', 'Reks · 12,4 кг Məmmədova Aysel10:00 Вакцинация · Quduzluq', 'Leyla Həsənova'],
    expected: 'Предстоящие записи',
    start: 'Начать приём',
  },
  en: {
    queue: 'Queue',
    emergency: ['10:05waiting 15 min', 'Pambıq Emergency Behaviour: DişləyirMəmmədova AyselMaşın vurub', 'Any vet'],
    reks: ['09:50waiting 30 min', 'Reks · 12.4 kg Məmmədova Aysel10:00 Vaccination · Quduzluq', 'Leyla Həsənova'],
    expected: 'Appointments to come',
    start: 'Start visit',
  },
} as const

describe('Today: the Queue, who is expected, and live updates (#81, seam 3)', () => {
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

  const queuePath = `${practicePath}/arrivals`
  function stubToday(who = me, routes: Routes = {}) {
    return stubApi(fetchMock, {
      'GET /api/me': () => Response.json(who),
      ...quietSchedule(who),
      [`GET ${visitsPath}`]: () => Response.json({ day: '2026-10-26', visits: [] }),
      [`GET ${queuePath}`]: () => Response.json({ arrivals: waiting }),
      [`GET ${practicePath}/appointments`]: () =>
        Response.json({ appointments: [{ ...booked, status: 'waiting' }, called] }),
      ...routes,
    })
  }
  const plain = (text: string | null) => (text ?? '').replaceAll('\u00a0', ' ')
  const cellsOf = (row: HTMLElement | undefined) =>
    within(row as HTMLElement)
      .getAllByRole('cell')
      .map((cell) => plain(cell.textContent))
  const asks = (asked: Asked[], path: string) => asked.filter((request) => request.path === path).length

  it.each(languages)(
    'in %s: who waits, for whom and since when, emergencies first, and who is still expected; axe finds no violation',
    async (language) => {
      stubToday(inLanguage(me, language))
      setLanguage(language)
      renderApp('/')
      const expected = queueWords[language]
      const queue = await screen.findByRole('table', { name: expected.queue })
      const [, emergency, reks] = within(queue).getAllByRole('row')
      expect(cellsOf(emergency).slice(0, 3)).toEqual(expected.emergency)
      expect(cellsOf(reks).slice(0, 3)).toEqual(expected.reks)

      // Whoever has come is expected no more; a house call is started, not checked in.
      const coming = await screen.findByRole('table', { name: expected.expected })
      expect(within(coming).getAllByRole('row')).toHaveLength(2)
      expect(within(coming).getByRole('button', { name: `${expected.start}: Mestan` })).toBeInTheDocument()
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )

  it('checks in somebody expected, and says so when a colleague was quicker or the patient waits already', async () => {
    const waits = Response.json(
      {
        type: 'about:blank',
        title: 'Waiting',
        status: 409,
        errors: [{ path: ['patient'], code: 'waiting', message: '' }],
      },
      { status: 409, headers: { 'content-type': 'application/problem+json' } },
    )
    const answers = [
      problemAnswer(409, 'The appointment cannot be checked in'),
      waits,
      Response.json({ id: booked.id }),
    ]
    const asked = stubToday(receptionist, {
      [`GET ${queuePath}`]: () => Response.json({ arrivals: [] }),
      [`GET ${practicePath}/appointments`]: () => Response.json({ appointments: [booked, called] }),
      [`PUT ${queuePath}/*`]: () => answers.shift() ?? problemAnswer(500, 'Internal server error'),
    })
    renderApp('/')
    const user = userEvent.setup()
    const checkIn = await screen.findByRole('button', { name: 'Gəlişi qeyd et: Reks' })
    // Not a receptionist's to start.
    expect(screen.queryByRole('button', { name: 'Qəbulu başlat: Mestan' })).toBeNull()
    expect(await screen.findByText('Gözləyən yoxdur')).toBeInTheDocument()

    await user.click(checkIn)
    expect(await screen.findByText('Növbə artıq dəyişib')).toBeInTheDocument()
    await waitFor(() => expect(asks(asked, queuePath)).toBeGreaterThan(1))
    await user.click(screen.getByRole('button', { name: 'Gəlişi qeyd et: Reks' }))
    expect(await screen.findByText('Bu pasiyent artıq növbədədir')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Gəlişi qeyd et: Reks' }))
    expect(await screen.findByText('Növbəyə əlavə edildi')).toBeInTheDocument()
    expect(asked.filter(({ method }) => method === 'PUT').map(({ body }) => body)).toEqual(
      Array(3).fill({ appointmentId: booked.id }),
    )
  })

  it('weighs the patient, refusing what no scales show, and takes out who left once asked', async () => {
    const [emergency] = waiting
    const asked = stubToday(receptionist, {
      [`PUT ${queuePath}/*`]: () => Response.json({ id: booked.id }),
      [`POST ${queuePath}/${emergency?.id}/leave`]: () => Response.json({ id: emergency?.id }),
    })
    renderApp('/')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Çəkisini ölç: Pambıq' }))
    const dialog = await screen.findByRole('dialog', { name: 'Çəkisini ölç: Pambıq' })
    const weight = within(dialog).getByRole('textbox', { name: 'Çəki, kq' })
    await user.type(weight, '900')
    await user.click(within(dialog).getByRole('button', { name: 'Yadda saxla' }))
    expect(await within(dialog).findByText('Çəkini', { exact: false })).toBeInTheDocument()
    expect(asked.some(({ method }) => method === 'PUT')).toBe(false)
    await user.clear(weight)
    await user.type(weight, '4,25')
    await user.click(within(dialog).getByRole('button', { name: 'Yadda saxla' }))
    expect(await screen.findByText('Çəki qeyd edildi')).toBeInTheDocument()
    const recorded = asked.find(({ method }) => method === 'PUT')
    expect(recorded?.path.startsWith(`${queuePath}/${emergency?.id}/weights/`)).toBe(true)
    expect(recorded?.body).toEqual({ kind: 'weight', value: 4.25, unit: 'kg' })

    await user.click(screen.getByRole('button', { name: 'Növbədən çıxar: Pambıq' }))
    const question = await screen.findByRole('dialog', { name: 'Pambıq növbədən çıxarılsın?' })
    expect(asked.some(({ method }) => method === 'POST')).toBe(false)
    await user.click(within(question).getByRole('button', { name: 'Növbədən çıxar' }))
    expect(await screen.findByText('Növbədən çıxarıldı')).toBeInTheDocument()
  })

  it('a vet starts the visit from the Queue, or a house call from its appointment, and it opens', async () => {
    const asked = stubToday(me, {
      [`PUT ${visitsPath}/*`]: () =>
        Response.json({ clientId: booked.client.id, patientId: booked.patient.id, visitId: booked.id }),
    })
    const { router } = renderApp('/')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Qəbulu başlat: Reks' }))
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/visits\//))
    await router.navigate({ to: '/' })
    await user.click(await screen.findByRole('button', { name: 'Qəbulu başlat: Mestan' }))
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/visits\//))
    expect(asked.filter(({ method }) => method === 'PUT').map(({ body }) => body)).toEqual([
      { arrivalId: waiting[1]?.id },
      { appointmentId: called.id },
    ])
  })

  it('story 13: asks again for what changed, and says when it hears nothing', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ now: new Date('2026-10-26T06:20:00.000Z'), shouldAdvanceTime: true })
    const asked = stubToday()
    renderApp('/')
    await screen.findByRole('table', { name: 'Növbə' })
    const [stream] = FakeEventSource.opened
    expect(stream?.url).toBe(`${practicePath}/events`)
    expect(FakeEventSource.opened).toHaveLength(1)

    const settled = async (change: () => void) => {
      const before = { queue: asks(asked, queuePath), visits: asks(asked, visitsPath) }
      act(change)
      await act(() => vi.advanceTimersByTimeAsync(100))
      return { queue: asks(asked, queuePath) - before.queue, visits: asks(asked, visitsPath) - before.visits }
    }
    // What changed before it was connected was not heard, so everything is asked for once.
    expect(await settled(() => stream?.connect())).toEqual({ queue: 1, visits: 1 })
    expect(await settled(() => stream?.tell('schedule'))).toEqual({ queue: 1, visits: 0 })
    expect(await settled(() => stream?.tell('visits'))).toEqual({ queue: 0, visits: 1 })

    // A connection that is back at once is nobody's concern.
    act(() => stream?.drop())
    await act(() => vi.advanceTimersByTimeAsync(3_000))
    act(() => stream?.connect())
    await act(() => vi.advanceTimersByTimeAsync(6_000))
    expect(screen.queryByText('Canlı yenilənmə dayandı')).toBeNull()

    act(() => stream?.drop(true))
    await act(() => vi.advanceTimersByTimeAsync(5_100))
    expect(screen.getByText('Canlı yenilənmə dayandı')).toBeInTheDocument()
    const polled = asks(asked, queuePath)
    await act(() => vi.advanceTimersByTimeAsync(30_100))
    expect(asks(asked, queuePath)).toBe(polled + 1)

    // The browser gave up on it, so a new one was asked for.
    expect(FakeEventSource.opened).toHaveLength(2)
    act(() => FakeEventSource.opened[1]?.connect())
    await waitFor(() => expect(screen.queryByText('Canlı yenilənmə dayandı')).toBeNull())
  })

  it('stops listening when it is left', async () => {
    stubToday()
    const { router } = renderApp('/')
    await screen.findByRole('table', { name: 'Növbə' })
    await act(() => router.navigate({ to: '/visits/new' }))
    await waitFor(() => expect(FakeEventSource.opened[0]?.readyState).toBe(FakeEventSource.CLOSED))
  })
})
