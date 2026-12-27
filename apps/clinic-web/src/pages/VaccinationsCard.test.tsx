import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import type { DueItem, PatientPreventive, PatientRecord, StaffRole } from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { i18next, setLanguage } from '../i18n'
import {
  type Answer,
  axeOptions,
  meOf,
  problemAnswer,
  quietSchedule,
  type Routes,
  renderApp,
  stubApi,
  violationsOf,
} from '../test-support'
import { daysAfter, practiceToday } from '../time'
import { recordOf } from './patient-test-support'

/**
 * A patient's vaccinations (#91; spec #90, story 3), seam 3: what is due and how soon, then what was given here and
 * elsewhere, in each language; nothing due for the dead (PT-4); one given elsewhere added, one made by mistake taken off.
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

const dueItem = (end: string, protocol: DueItem['protocol'], days: number): DueItem => ({
  id: idOf(end),
  version: 1,
  protocol,
  recheck: null,
  dueOn: daysAfter(today, days),
  status: 'due',
  handled: null,
  appointment: null,
})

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
  due: [dueItem('f01', deworming, -12), dueItem('f02', rabies, 5), dueItem('f03', rabies, 200)],
  protocols: [
    { ...rabies, interval: { days: 365, young: null }, productIds: [] },
    { ...deworming, interval: { days: 90, young: { untilWeeks: 26, days: 30 } }, productIds: [] },
  ],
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

type Opened = { record?: PatientRecord; answer?: () => Answer; role?: StaffRole; routes?: Routes }

async function opened(
  language: Language,
  { record = reks, answer = () => Response.json(preventive), role = 'veterinarian', routes = {} }: Opened = {},
) {
  const asked = stubApi(fetchMock, {
    'GET /api/me': () => Response.json(meOf({ language, practice: { ...me.practice, roles: [role] } })),
    ...quietSchedule(me),
    [`GET ${practicePath}/visits`]: () => Response.json({ day: '2026-10-27', visits: [] }),
    [`GET ${practicePath}/patients/${reks.id}`]: () => Response.json(record),
    [`GET ${practicePath}/patients/${reks.id}/preventive`]: answer,
    ...routes,
  })
  renderApp(`/patients/${reks.id}`)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('tab', { name: words[language].tab }))
  return { asked, user, region: await screen.findByRole('region', { name: words[language].tab }) }
}

describe('a patient’s vaccinations (#91, #92, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    dismissToast()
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

  const t = (key: string) => i18next.t(key as 'action.save')
  const patientPath = `${practicePath}/patients/${reks.id}/preventive`
  const openDialog = async (user: UserEvent, region: HTMLElement) => {
    await user.click(await within(region).findByRole('button', { name: t('preventive.add') }))
    return within(await screen.findByRole('dialog', { name: t('preventive.add') }))
  }

  it.each(languages)(
    '%s: one given elsewhere is copied from the passport, its next date proposed',
    async (language) => {
      let refusals = 1
      const added: PatientPreventive = { ...preventive, due: [] }
      const { asked, user, region } = await opened(language, {
        role: 'receptionist',
        routes: {
          [`PUT ${patientPath}/*`]: () =>
            refusals-- > 0 ? problemAnswer(409, 'The id is another record') : Response.json(added),
        },
      })
      const dialog = await openDialog(user, region)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      const field = (key: string) => dialog.getByRole('textbox', { name: new RegExp(`^${t(key)}`) })
      const save = () => user.click(dialog.getByRole('button', { name: t('action.save') }))
      await save()
      expect(await dialog.findByText(t('field.protocol'))).toBeInTheDocument()
      expect(dialog.getByText(t('field.required'))).toBeInTheDocument()

      await user.selectOptions(dialog.getByRole('combobox'), rabies.name[language])
      const separator = language === 'en' ? '/' : '.'
      await user.type(field('preventive.givenOn'), ['02', '03', '2026'].join(separator))
      await user.type(field('preventive.product'), 'Rabisin')
      expect(field('preventive.nextDue')).toHaveValue(['02', '03', '2027'].join(separator))
      await save()
      await user.click(await dialog.findByRole('button', { name: t('error.conflict.button') }))
      await save()
      expect(await screen.findByText(t('toast.vaccination.added'))).toBeInTheDocument()
      expect(screen.queryByRole('dialog')).toBeNull()
      const sent = asked.filter(({ method }) => method === 'PUT')
      expect(sent.map(({ body }) => body)).toEqual(
        Array(2).fill({
          protocolId: rabies.id,
          givenOn: '2026-03-02',
          nextDueOn: '2027-03-02',
          product: 'Rabisin',
          batchNumber: '',
        }),
      )
      // Refused for its id, it is sent under another one.
      expect(sent[0]?.path).not.toBe(sent[1]?.path)
      expect(within(region).getAllByRole('listitem')).toHaveLength(2)
    },
  )

  it('PT-3: another day given proposes another next one, sooner while the animal was young', async () => {
    setLanguage('en')
    const { user, region } = await opened('en', { record: recordOf({ birthDate: '2026-01-10' }) })
    const dialog = await openDialog(user, region)
    const field = (name: RegExp) => dialog.getByRole('textbox', { name })
    await user.selectOptions(dialog.getByRole('combobox'), 'Deworming')
    await user.type(field(/^Date given/), '01/03/2026{Tab}')
    expect(field(/^Next due/)).toHaveValue('31/03/2026')
    await user.clear(field(/^Date given/))
    await user.type(field(/^Date given/), '01/10/2026{Tab}')
    expect(field(/^Next due/)).toHaveValue('30/12/2026')
    await user.clear(field(/^Date given/))
    await user.type(field(/^Date given/), '01/01/2026{Tab}')
    expect(await dialog.findByText('Choose a day between the date of birth and today')).toBeInTheDocument()
  })

  it('a record made by mistake is taken off; what was given at a visit, by whoever gives', async () => {
    setLanguage('en')
    const without = { ...preventive, records: preventive.records.slice(1) }
    const { user, region } = await opened('en', {
      routes: { [`POST ${patientPath}/${idOf('e01')}/remove`]: () => Response.json(without) },
    })
    await user.click(await within(region).findByRole('button', { name: `Remove record: Rabies, 2\u00a0Mar\u00a02026` }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Remove the record?' }))
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    await user.click(dialog.getByRole('button', { name: 'Remove record' }))
    expect(await screen.findByText('Record removed')).toBeInTheDocument()
    expect(within(region).getAllByRole('listitem')).toHaveLength(4)

    cleanup()
    const desk = await opened('en', { role: 'receptionist' })
    await waitFor(() => expect(within(desk.region).getAllByRole('button', { name: /^Remove record/ })).toHaveLength(1))
  })
})
