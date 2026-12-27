import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import type { Administration, Me, NewAdministration, UsableLots } from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { dismissToast, formatDate } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { i18next, setLanguage } from '../i18n'
import { axeOptions, meOf, renderApp, violationsOf } from '../test-support'
import { daysAfter, practiceToday } from '../time'
import {
  card,
  catProtocols,
  choose,
  me,
  products,
  stubPrescriptionApi as stub,
  visitId,
} from './prescription-test-support'

/**
 * A vaccine given on the visit page (#91; spec #90, stories 1 and 2; PT-3), seam 3: the protocol it is given under,
 * proposed from the last time, and when the next one is due, proposed by the protocol and changed by the vet. The rest
 * of the form is VisitPage.given.test.tsx's.
 */

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const lots: UsableLots['lots'] = [
  { id: '019a3f00-0000-7000-8000-000000000b01', number: 'L-1', expiryOn: '2027-05-31', onHand: 9, stockLocation: null },
]
const [rabies, deworming] = catProtocols as [(typeof catProtocols)[number], (typeof catProtocols)[number]]
const maropitant = products.find((item) => item.names.en === 'Maropitant')?.id as string

const words = {
  az: {
    card: 'Qəbulda tətbiq edilib',
    search: 'Dərman və ya sərfiyyat materialı əlavə et',
    drug: 'Maropitant 10 mg/ml',
    dose: 'Doza',
    route: 'Yeridilmə yolu',
    protocol: 'Peyvənd və ya profilaktika',
    none: 'Yoxdur',
    rabies: 'Quduzluq',
    next: 'Növbəti tarix',
    later: 'Edildiyi tarixdən sonrakı günü seçin',
    record: 'Qeydə al',
  },
  ru: {
    card: 'Применено на приёме',
    search: 'Добавить препарат или расходный материал',
    drug: 'Маропитант 10 mg/ml',
    dose: 'Доза',
    route: 'Путь введения',
    protocol: 'Вакцинация или профилактика',
    none: 'Нет',
    rabies: 'Бешенство',
    next: 'Следующая дата',
    later: 'Выберите день после даты проведения',
    record: 'Записать',
  },
  en: {
    card: 'Given in the room',
    search: 'Add a medication or consumable',
    drug: 'Maropitant 10 mg/ml',
    dose: 'Dose',
    route: 'Route',
    protocol: 'Vaccination or prevention',
    none: 'None',
    rabies: 'Rabies',
    next: 'Next due',
    later: 'Choose a day after the date given',
    record: 'Record',
  },
} as const satisfies Record<Language, unknown>
type Words = (typeof words)[Language]

describe('a vaccine given on the visit page (#91, seam 3)', () => {
  beforeEach(async () => {
    fetchMock.mockReset()
    dismissToast()
    await act(() => setLanguage('en'))
  })

  const today = practiceToday(me.practice.timeZone)
  /** A day as its field shows it. */
  const inField = (day: string, language: Language) =>
    day
      .split('-')
      .reverse()
      .join(language === 'en' ? '/' : '.')
  const inDays = (days: number) => daysAfter(today, days)

  async function opened(language: Language = 'en') {
    const who: Me = meOf({ language, practice: { ...me.practice, roles: ['assistant'] } })
    const { server, asked } = stub(fetchMock, [], who)
    server.lots = lots
    renderApp(`/visits/${visitId}`)
    const w = words[language]
    const region = await card(w.card)
    const user = userEvent.setup()
    const form = () => choose(user, region, w.search, 'maro', w.drug)
    return { server, asked, w, region, user, form }
  }
  const text = (form: HTMLElement, name: string) =>
    within(form).getByRole('textbox', { name: new RegExp(`^${name}( \\*)?$`) }) as HTMLInputElement
  const pick = (form: HTMLElement, name: string) =>
    within(form).getByRole('combobox', { name: new RegExp(`^${name}`) }) as HTMLSelectElement
  /** One ampoule under the skin. */
  const filled = async (user: UserEvent, form: HTMLElement, w: Words) => {
    await user.type(text(form, w.dose), '1')
    await user.selectOptions(pick(form, w.route), 'subcutaneous')
  }
  const press = (user: UserEvent, region: HTMLElement, name: string) =>
    user.click(within(region).getByRole('button', { name }))
  const sent = (asked: { body: unknown }[]) => (asked.at(-1)?.body as NewAdministration | undefined)?.schedule

  it.each(languages)(
    '%s: a rabies vaccine is due again in a year, says so in the table, and is proposed as one the next time',
    async (language) => {
      const { w, region, user, form, asked } = await opened(language)
      let fields = await form()
      expect(pick(fields, w.protocol).selectedOptions[0]?.textContent).toBe(w.none)
      expect(within(fields).queryByRole('textbox', { name: w.next })).toBeNull()
      await filled(user, fields, w)
      await user.selectOptions(pick(fields, w.protocol), w.rabies)
      expect(text(fields, w.next).value).toBe(inField(inDays(365), language))
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      await press(user, region, w.record)

      const next = i18next.t('preventive.nextDueOn', { date: formatDate(inDays(365)) })
      await waitFor(() => expect(region.querySelector('tbody')?.textContent).toContain(`${w.rabies} · ${next}`))
      expect(sent(asked)).toEqual({ protocolId: rabies.id, nextDueOn: inDays(365) })

      fields = await form()
      expect(pick(fields, w.protocol).value).toBe(rabies.id)
      expect(text(fields, w.next).value).toBe(inField(inDays(365), language))
    },
  )

  it('PT-3: the protocol proposes the day and the vet changes it, or leaves none', async () => {
    const { w, region, user, form, asked, server } = await opened()
    server.preventive = { ...server.preventive, protocols: [rabies, { ...deworming, productIds: [maropitant] }] }
    let fields = await form()
    expect(text(fields, w.next).value).toBe(inField(inDays(90), 'en'))
    await filled(user, fields, w)
    await user.clear(text(fields, w.next))
    await user.type(text(fields, w.next), '01.01.2020')
    await press(user, region, w.record)
    expect(await within(fields).findByText(w.later)).toBeTruthy()
    expect(asked).toEqual([])
    await user.clear(text(fields, w.next))
    await press(user, region, w.record)
    await waitFor(() => expect(sent(asked)).toEqual({ protocolId: deworming.id, nextDueOn: null }))

    fields = await form()
    await filled(user, fields, w)
    await user.selectOptions(pick(fields, w.protocol), w.none)
    await press(user, region, w.record)
    await waitFor(() => expect(asked).toHaveLength(2))
    expect(sent(asked)).toBeUndefined()
  })

  it('one given with nobody saying so is recorded after it, as of the day it was given (#92)', async () => {
    const { server } = stub(fetchMock)
    server.administrations = [
      {
        id: '019a3f00-0000-7000-8000-000000000c01',
        productId: maropitant,
        names: { az: null, ru: null, en: 'Maropitant' },
        strength: null,
        unit: 'ampoule',
        given: { dose: 1, route: 'subcutaneous', calculation: null },
        quantity: 1,
        batch: { number: 'L-1', expiryOn: '2027-05-31' },
        schedule: null,
        givenBy: { id: me.id, displayName: 'Leyla Həsənova' },
        // After midnight in Baku.
        givenAt: '2026-10-26T21:20:00.000Z',
      },
    ]
    const asked: unknown[] = []
    const routed = fetchMock.getMockImplementation() as typeof fetch
    fetchMock.mockImplementation(async (input, init) => {
      const request = input as Request
      if (!request.url.endsWith('/schedule')) return routed(input, init)
      const schedule = await request.json()
      asked.push(schedule)
      const [given] = server.administrations as [Administration]
      const { id, kind, name } = rabies
      return Response.json({
        administrations: [{ ...given, schedule: { protocol: { id, kind, name }, nextDueOn: schedule.nextDueOn } }],
      })
    })
    renderApp(`/visits/${visitId}`)
    const region = await card(words.az.card)
    const user = userEvent.setup()
    await user.click(await within(region).findByRole('button', { name: 'Növbəti tarixi təyin et: Maropitant' }))
    const dialog = await screen.findByRole('dialog', { name: 'Növbəti tarixi təyin et' })
    await user.selectOptions(await within(dialog).findByRole('combobox'), 'Quduzluq')
    expect(text(dialog, 'Növbəti tarix').value).toBe('27.10.2027')
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    await user.click(within(dialog).getByRole('button', { name: 'Yadda saxla' }))
    await waitFor(() => expect(region.querySelector('tbody')?.textContent).toContain('Quduzluq · Növbəti tarix:'))
    expect(asked).toEqual([{ protocolId: rabies.id, nextDueOn: '2027-10-27' }])
    expect(within(region).queryByRole('button', { name: /təyin et/ })).toBeNull()
  })
})
