import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PatientPreventive, PatientRecord } from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { type Answer, axeOptions, meOf, quietSchedule, renderApp, stubApi, violationsOf } from '../test-support'
import { daysAfter, practiceToday } from '../time'
import { recordOf } from './patient-test-support'

/**
 * A patient's vaccinations (#91; spec #90, story 3), seam 3: what is due and how soon, then what was given here and
 * elsewhere, in each language; nothing due for the dead (PT-4).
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
const protocol = (kind: 'vaccine' | 'deworming', end: string, [az, ru, en]: [string, string, string]) => ({
  id: idOf(end),
  kind,
  name: { az, ru, en },
})
const rabies = protocol('vaccine', 'd01', ['Quduzluq', 'Бешенство', 'Rabies'])
const deworming = protocol('deworming', 'd02', ['Dehelmintizasiya', 'Дегельминтизация', 'Deworming'])
const leyla = { id: me.id, displayName: 'Leyla Həsənova' }

const preventive: PatientPreventive = {
  records: [
    {
      id: idOf('e01'),
      protocol: rabies,
      givenOn: '2026-03-02',
      nextDueOn: '2027-03-02',
      source: {
        at: 'visit',
        visitId: idOf('0f1'),
        administrationId: idOf('c01'),
        names: { az: null, ru: null, en: 'Nobivac Rabies' },
        strength: null,
        batch: { number: 'A-17', expiryOn: '2027-05-31' },
      },
      recordedBy: leyla,
    },
    {
      id: idOf('e02'),
      protocol: deworming,
      givenOn: '2025-11-20',
      nextDueOn: null,
      source: { at: 'elsewhere', product: 'Milpro', batchNumber: null },
      recordedBy: leyla,
    },
  ],
  due: [
    { id: idOf('f01'), protocol: deworming, dueOn: daysAfter(today, -12) },
    { id: idOf('f02'), protocol: rabies, dueOn: daysAfter(today, 5) },
    { id: idOf('f03'), protocol: rabies, dueOn: daysAfter(today, 200) },
  ],
  protocols: [],
}

const words = {
  az: {
    tab: 'Peyvəndlər',
    late: '12 gün gecikib',
    soon: '5 gün qalıb',
    here: 'Nobivac Rabies · Seriya: A-17 · Leyla Həsənova · Növbəti tarix: 02.03.2027',
    elsewhere: 'Başqa yerdə edilib · Milpro · Leyla Həsənova',
    none: 'Peyvənd qeyd edilməyib',
  },
  ru: {
    tab: 'Вакцинация',
    late: 'Просрочено на 12 дней',
    soon: 'Через 5 дней',
    here: 'Nobivac Rabies · Серия: A-17 · Leyla Həsənova · Следующая дата: 02.03.2027',
    elsewhere: 'Сделано в другом месте · Milpro · Leyla Həsənova',
    none: 'Вакцинаций пока нет',
  },
  en: {
    tab: 'Vaccinations',
    late: 'Overdue by 12 days',
    soon: 'Due in 5 days',
    here: 'Nobivac Rabies · Batch: A-17 · Leyla Həsənova · Next due: 2 Mar 2027',
    elsewhere: 'Given elsewhere · Milpro · Leyla Həsənova',
    none: 'No vaccinations recorded',
  },
} as const satisfies Record<Language, unknown>

/** Text as a person reads it: no-break spaces as plain ones. */
const read = (element: HTMLElement) => element.textContent?.replaceAll('\u00a0', ' ')

async function opened(
  language: Language,
  { record = reks, answer = () => Response.json(preventive) }: { record?: PatientRecord; answer?: () => Answer } = {},
) {
  stubApi(fetchMock, {
    'GET /api/me': () => Response.json(meOf({ language })),
    ...quietSchedule(me),
    [`GET ${practicePath}/visits`]: () => Response.json({ day: '2026-10-27', visits: [] }),
    [`GET ${practicePath}/patients/${reks.id}`]: () => Response.json(record),
    [`GET ${practicePath}/patients/${reks.id}/preventive`]: answer,
  })
  renderApp(`/patients/${reks.id}`)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: words[language].tab }))
  return { user, region: await screen.findByRole('region', { name: words[language].tab }) }
}

describe('a patient’s vaccinations (#91, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    setLanguage('az')
  })

  it.each(languages)('%s: what is due first, then what was given, here and elsewhere', async (language) => {
    const { region } = await opened(language)
    const w = words[language]
    const items = (await within(region).findAllByRole('listitem')).map(read)
    expect(items).toHaveLength(5)
    expect(items[0]).toContain(w.late)
    expect(items[1]).toContain(w.soon)
    expect(items[2]).toMatch(new RegExp(`^${rabies.name[language]}.{10,12}$`))
    expect(items[3]).toContain(w.here)
    expect(items[4]).toContain(w.elsewhere)
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  })

  it('PT-4: nothing is due for a patient who died; what was given stays', async () => {
    const { region } = await opened('en', {
      record: recordOf({ lifeStatus: 'deceased', deceasedOn: '2026-10-01' }),
    })
    await waitFor(() => expect(within(region).getAllByRole('listitem')).toHaveLength(2))
  })

  it('with none it says so, and unread it can be asked again', async () => {
    let answer: Answer = 'offline'
    const { user, region } = await opened('en', { answer: () => answer })
    answer = Response.json({ records: [], due: [], protocols: [] })
    await user.click(await within(region).findByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(words.en.none)).toBeTruthy()
  })
})
