import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DoseBasis, Prescription } from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { dismissToast, formatDate } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import { axeOptions, meOf, renderApp, violationsOf } from '../test-support'
import { wallClock } from '../time'
import {
  amoxicillin,
  card,
  choose,
  linesOf,
  NBSP,
  noBasis,
  prescriptionOf,
  stubPrescriptionApi as stub,
  visitId,
} from './prescription-test-support'

/**
 * The dose calculator on a prescription line (#44; spec #41, "The dose calculator"; stories 14 to 25), seam 3: each of
 * its states in each language, what the form takes from it, and what a saved line shows. The card around it is
 * VisitPage.prescription.test.tsx; the arithmetic is packages/contracts/src/dose.test.ts.
 */

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()

/** 0.5 mg in a millilitre, 0.05 mg per kg for a cat by any route and up to 0.1; weighed today at 4.2 kg. */
const basis: DoseBasis = {
  weight: { kg: 4.2, occurredAt: daysAgo(0), onThisVisit: true },
  concentration: { amount: 0.5, unit: 'mg' },
  doses: [
    { route: null, usualPerKg: 0.05, maxPerKg: 0.1, unit: 'mg' },
    { route: 'subcutaneous', usualPerKg: 200, maxPerKg: null, unit: 'mcg' },
  ],
}
/** A day as the page writes it. */
const dayOf = (instant: string, locale: Language) => formatDate(wallClock(instant, 'Asia/Baku'), { locale })

const n = NBSP
const words = {
  az: {
    title: 'Resept',
    search: 'Dərman əlavə et',
    typed: 'göz',
    name: 'Göz damcısı',
    perKg: '1 kq üçün doza',
    dose: 'Doza',
    suffix: 'mq/kq',
    working: `4,2${n}kq × 0,05${n}mq/kq ÷ 0,5${n}mq/ml = 0,42${n}ml`,
    lastWeight: `Son çəki: 4,2${n}kq`,
    old: 'Çəki 30 gündən əvvəl ölçülüb',
    aboveMax: 'Maksimum dozadan yüksəkdir',
    max: `Bu növ üçün maksimum 0,1${n}mq/kq. Dozanı yoxlayın; yadda saxlamaq mümkündür.`,
    noWeight: 'Dozanı hesablamaq üçün çəkini qeyd edin',
    noConcentration: 'Doza hesablana bilmir: məhsulun qatılığı göstərilməyib',
    units: 'Doza hesablana bilmir: doza və qatılıq vahidləri uyğun gəlmir',
    route: 'Yeridilmə yolu',
    eye: 'Gözə',
    frequency: 'Tezlik',
    once: 'Bir dəfə',
    add: 'Əlavə et',
    saved: `1${n}ml`,
    calculated: `Hesablanıb: 4,2${n}kq × 0,2${n}mq/kq ÷ 0,5${n}mq/ml = 1,68${n}ml`,
  },
  ru: {
    title: 'Рецепт',
    search: 'Добавить препарат',
    typed: 'глаз',
    name: 'Глазные капли',
    perKg: 'Доза на кг',
    dose: 'Доза',
    suffix: 'мг/кг',
    working: `4,2${n}кг × 0,05${n}мг/кг ÷ 0,5${n}мг/мл = 0,42${n}мл`,
    lastWeight: `Последний вес: 4,2${n}кг`,
    old: 'Вес измерен более 30 дней назад',
    aboveMax: 'Выше максимальной дозы',
    max: `Максимум для этого вида: 0,1${n}мг/кг. Проверьте дозу; сохранить её можно.`,
    noWeight: 'Запишите вес, чтобы рассчитать дозу',
    noConcentration: 'Дозу нельзя рассчитать: у препарата не указана концентрация',
    units: 'Дозу нельзя рассчитать: единицы дозы и концентрации не совпадают',
    route: 'Путь введения',
    eye: 'В глаз',
    frequency: 'Частота',
    once: 'Однократно',
    add: 'Добавить',
    saved: `1${n}мл`,
    calculated: `Рассчитано: 4,2${n}кг × 0,2${n}мг/кг ÷ 0,5${n}мг/мл = 1,68${n}мл`,
  },
  en: {
    title: 'Prescription',
    search: 'Add a medication',
    typed: 'eye',
    name: 'Eye drops',
    perKg: 'Dose per kg',
    dose: 'Dose',
    suffix: 'mg/kg',
    working: `4.2${n}kg × 0.05${n}mg/kg ÷ 0.5${n}mg/ml = 0.42${n}ml`,
    lastWeight: `Last weight: 4.2${n}kg`,
    old: 'The weight is more than 30 days old',
    aboveMax: 'Above the maximum dose',
    max: `The maximum for this species is 0.1${n}mg/kg. Check the dose; it can still be saved.`,
    noWeight: 'Record the weight to calculate the dose',
    noConcentration: 'The dose cannot be calculated: the product has no concentration',
    units: 'The dose cannot be calculated: its units do not match the concentration',
    route: 'Route',
    eye: 'Into the eye',
    frequency: 'Frequency',
    once: 'Once',
    add: 'Add',
    saved: `1${n}ml`,
    calculated: `Calculated: 4.2${n}kg × 0.2${n}mg/kg ÷ 0.5${n}mg/ml = 1.68${n}ml`,
  },
} as const satisfies Record<Language, unknown>

/** The form of the eye drops, opened from the search, and what is in it. */
async function opened(language: Language, from: DoseBasis, prescriptions: Prescription[] = []) {
  const api = stub(fetchMock, prescriptions, meOf({ language }))
  api.server.basis = from
  setLanguage(language)
  const user = userEvent.setup()
  renderApp(`/visits/${visitId}`)
  const w = words[language]
  const region = await card(w.title)
  const form = await choose(user, region, w.search, w.typed, w.name)
  return { ...api, user, region, form, w, ...fieldsOf(form, language) }
}
const fieldsOf = (form: HTMLElement, language: Language) => {
  const field = (name: string) => within(form).queryByRole('textbox', { name: new RegExp(`^${name}( \\*)?$`) })
  return {
    perKg: () => field(words[language].perKg),
    dose: () => field(words[language].dose) as HTMLInputElement,
  }
}
/** Text as the queries read it, where a space that does not break is a space. */
const read = (text: string) => text.replaceAll(NBSP, ' ')

const violations = async () => violationsOf(await axe(document.body, axeOptions))

describe('the dose calculator on a prescription line (#44, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    setLanguage('az')
    dismissToast()
  })

  it.each(languages)(
    'in %s, the usual dose and today’s weight fill the dose; above the maximum warns and still saves, and the line shows what it came from',
    async (language) => {
      const { asked, user, region, form, w, perKg, dose } = await opened(language, basis)
      await waitFor(() => expect(perKg()).toHaveValue(language === 'en' ? '0.05' : '0,05'))
      await waitFor(() => expect(dose()).toHaveValue(language === 'en' ? '0.42' : '0,42'))
      expect(within(form).getByText(read(w.working))).toBeInTheDocument()
      expect(within(form).getByText(read(w.suffix))).toBeInTheDocument()
      expect(within(form).queryByRole('note')).toBeNull()

      await user.clear(perKg() as HTMLElement)
      await user.type(perKg() as HTMLElement, language === 'en' ? '0.2' : '0,2')
      expect(dose()).toHaveValue(language === 'en' ? '1.68' : '1,68')
      expect(within(form).getByText(read(w.aboveMax))).toBeInTheDocument()
      expect(within(form).getByText(read(w.max))).toBeInTheDocument()
      expect(await violations()).toEqual([])

      // Rounded by the vet to what can be measured, the line keeps both.
      await user.clear(dose())
      await user.type(dose(), '1')
      await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(w.route) }), w.eye)
      await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(w.frequency) }), w.once)
      expect(dose()).toHaveValue('1')
      await user.click(within(form).getByRole('button', { name: w.add }))
      await waitFor(() => expect(linesOf(region)).toHaveLength(1))
      expect(linesOf(region)[0]?.[1]).toBe(`${w.saved} · ${w.eye} · ${w.once}${w.calculated}`)
      expect(asked[0]?.body).toMatchObject({ line: { dose: 1, calculation: { perKg: 0.2, unit: 'mg', shown: 1.68 } } })
      expect(await violations()).toEqual([])
    },
    20_000,
  )

  it.each(languages)('in %s, an earlier weight shows its date, and one older than 30 days warns', async (language) => {
    const old = { kg: 4.2, occurredAt: daysAgo(60), onThisVisit: false }
    const { form, w, dose } = await opened(language, { ...basis, weight: old })
    expect(await within(form).findByText(read(w.old))).toBeInTheDocument()
    expect(
      within(form).getByText(
        (text) =>
          text.startsWith(read(`${w.lastWeight}, ${dayOf(old.occurredAt, language)}`)) &&
          text.endsWith(read(w.working)),
      ),
    ).toBeInTheDocument()
    await waitFor(() => expect(dose()).toHaveValue(language === 'en' ? '0.42' : '0,42'))
    expect(await violations()).toEqual([])
  })

  it('a weight from last week shows its date and does not warn', async () => {
    const recent = { kg: 4.2, occurredAt: daysAgo(7), onThisVisit: false }
    const { form, w } = await opened('az', { ...basis, weight: recent })
    expect(await within(form).findByText((text) => text.startsWith(read(w.lastWeight)))).toBeInTheDocument()
    expect(within(form).queryByText(w.old)).toBeNull()
  })

  it.each(
    languages.flatMap((language) =>
      (
        [
          ['noWeight', { ...basis, weight: null }],
          ['noConcentration', { ...basis, concentration: null }],
          ['units', { ...basis, concentration: { amount: 100, unit: 'iu' } }],
        ] as const
      ).map(([state, from]) => [language, state, from] as const),
    ),
  )('in %s, %s says why no dose is worked out, and one can still be typed', async (language, state, from) => {
    const { asked, user, region, form, w, perKg, dose } = await opened(language, from)
    expect(await within(form).findByText(w[state])).toBeInTheDocument()
    expect(perKg()).toBeNull()
    expect(dose()).toHaveValue('')
    expect(await violations()).toEqual([])
    await user.type(dose(), '1')
    await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(w.route) }), w.eye)
    await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(w.frequency) }), w.once)
    await user.click(within(form).getByRole('button', { name: w.add }))
    await waitFor(() => expect(linesOf(region)).toHaveLength(1))
    expect(asked[0]?.body).not.toHaveProperty('line.calculation')
  })

  it('a route with its own usual dose brings it, with its unit; a dose per kg the vet typed keeps its own', async () => {
    const { user, form, w, perKg, dose } = await opened('az', basis)
    const route = within(form).getByRole('combobox', { name: new RegExp(w.route) })
    await waitFor(() => expect(perKg()).toHaveValue('0,05'))
    await user.selectOptions(route, 'Dərialtı')
    expect(perKg()).toHaveValue('200')
    expect(within(form).getByText('mkq/kq')).toBeInTheDocument()
    expect(dose()).toHaveValue('1,68')
    await user.selectOptions(route, w.eye)
    expect(perKg()).toHaveValue('0,05')

    await user.clear(perKg() as HTMLElement)
    await user.type(perKg() as HTMLElement, '0,06')
    await user.selectOptions(route, 'Dərialtı')
    expect(perKg()).toHaveValue('0,06')
    expect(within(form).getByText('mq/kq')).toBeInTheDocument()
    expect(dose()).toHaveValue('0,5')
  })

  it('a dose per kg cleared saves the dose alone; one that is no number says what to enter', async () => {
    const { asked, user, region, form, w, perKg, dose } = await opened('az', basis)
    await waitFor(() => expect(perKg()).toHaveValue('0,05'))
    await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(w.route) }), w.eye)
    await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(w.frequency) }), w.once)
    await user.clear(perKg() as HTMLElement)
    await user.type(perKg() as HTMLElement, 'abc')
    await user.click(within(form).getByRole('button', { name: w.add }))
    expect(await within(form).findByText('1 kq üçün dozanı daxil edin, məsələn 0,5')).toBeInTheDocument()
    expect(asked).toEqual([])
    await user.clear(perKg() as HTMLElement)
    await user.clear(dose())
    await user.type(dose(), '1')
    await user.click(within(form).getByRole('button', { name: w.add }))
    await waitFor(() => expect(linesOf(region)).toHaveLength(1))
    expect(asked[0]?.body).not.toHaveProperty('line.calculation')
  })

  it('PT-2: a saved dose still shows the weight it came from after a corrected one, until the vet calculates again', async () => {
    const saved = {
      weightKg: 4.2,
      perKg: 0.05,
      unit: 'mg',
      concentration: { amount: 0.5, unit: 'mg' },
      amount: 0.42,
    } as const
    const { server, asked } = stub(fetchMock, [
      prescriptionOf({ lines: [{ ...amoxicillin, unit: 'ml', dose: 0.42, calculation: saved }] }),
    ])
    server.basis = { ...basis, weight: { kg: 3.9, occurredAt: daysAgo(0), onThisVisit: true } }
    const user = userEvent.setup()
    renderApp(`/visits/${visitId}`)
    const region = await card('Resept')
    expect(within(region).getByText(read(`Hesablanıb: 4,2${n}kq × 0,05${n}mq/kq`))).toBeInTheDocument()

    const edit = async () => {
      await user.click(within(region).getByRole('button', { name: /^Redaktə et/ }))
      const form = await within(region).findByRole('form')
      await within(form).findByText('Bu doza hesablandıqdan sonra çəki dəyişib')
      return { form, ...fieldsOf(form, 'az') }
    }
    // Saved again as it is, nothing is worked out again.
    let { form, dose } = await edit()
    expect(within(form).getByText(read(words.az.working))).toBeInTheDocument()
    expect(dose()).toHaveValue('0,42')
    await user.click(within(form).getByRole('button', { name: 'Yadda saxla' }))
    await waitFor(() => expect(within(region).queryByRole('form')).toBeNull())
    expect(asked[0]?.body).not.toHaveProperty('calculation')
    expect(within(region).getByText(read(`Hesablanıb: 4,2${n}kq × 0,05${n}mq/kq`))).toBeInTheDocument()

    ;({ form, dose } = await edit())
    await user.click(within(form).getByRole('button', { name: 'Yenidən hesabla' }))
    expect(dose()).toHaveValue('0,39')
    expect(await violations()).toEqual([])
    await user.click(within(form).getByRole('button', { name: 'Yadda saxla' }))
    await waitFor(() => expect(within(region).queryByRole('form')).toBeNull())
    expect(asked[1]?.body).toMatchObject({ dose: 0.39, calculation: { perKg: 0.05, unit: 'mg', shown: 0.39 } })
    expect(within(region).getByText(read(`Hesablanıb: 3,9${n}kq × 0,05${n}mq/kq`))).toBeInTheDocument()
  })

  it('a weight taken on this visit more than 30 days ago shows its date and warns too', async () => {
    const old = { kg: 4.2, occurredAt: daysAgo(31) }
    const { form, w } = await opened('az', {
      ...basis,
      weight: { ...old, onThisVisit: true },
    })
    expect(await within(form).findByText(w.old)).toBeInTheDocument()
    expect(
      within(form).getByText((text) => text.startsWith(`${read(w.lastWeight)}, ${dayOf(old.occurredAt, 'az')}`)),
    ).toBeInTheDocument()
  })

  it('a dose that rounds to nothing, and a dose per kg cleared, take back the dose offered before', async () => {
    const { user, w, form, perKg, dose } = await opened('az', basis)
    await waitFor(() => expect(dose()).toHaveValue('0,42'))
    await user.clear(perKg() as HTMLElement)
    expect(dose()).toHaveValue('')
    await user.type(perKg() as HTMLElement, '0,0001')
    expect(dose()).toHaveValue('')
    await user.click(within(form).getByRole('button', { name: w.add }))
    expect(await within(form).findByText('Dozanı daxil edin, məsələn 0,5')).toBeInTheDocument()

    // A dose the vet typed is theirs, and stays.
    await user.type(dose(), '0,3')
    await user.clear(perKg() as HTMLElement)
    await user.type(perKg() as HTMLElement, '0,05')
    expect(dose()).toHaveValue('0,3')
  })

  it('a route whose usual dose cannot be worked out turns the calculator off, and another route turns it on again', async () => {
    const doses: DoseBasis['doses'] = [
      { route: 'eye', usualPerKg: 0.05, maxPerKg: null, unit: 'mg' },
      { route: 'subcutaneous', usualPerKg: 100, maxPerKg: null, unit: 'iu' },
    ]
    const { user, form, w, perKg, dose } = await opened('az', { ...basis, doses })
    const route = within(form).getByRole('combobox', { name: new RegExp(w.route) })
    await user.selectOptions(route, w.eye)
    await waitFor(() => expect(dose()).toHaveValue('0,42'))
    await user.selectOptions(route, 'Dərialtı')
    expect(within(form).getByText(w.units)).toBeInTheDocument()
    expect(perKg()).toBeNull()
    expect(dose()).toHaveValue('')
    await user.selectOptions(route, w.eye)
    expect(perKg()).toHaveValue('0,05')
    expect(dose()).toHaveValue('0,42')
    // A route with no usual dose of its own starts from none.
    await user.selectOptions(route, 'Ağızdan')
    expect(perKg()).toHaveValue('')
    expect(dose()).toHaveValue('')
  })

  it('in English, a dose per kg in the thousands is worked out and saved as it is', async () => {
    const { asked, user, region, form, w, perKg, dose } = await opened('en', {
      weight: basis.weight,
      concentration: { amount: 10_000, unit: 'iu' },
      doses: [{ route: null, usualPerKg: 22_000, maxPerKg: null, unit: 'iu' }],
    })
    await waitFor(() => expect(perKg()).toHaveValue('22,000'))
    await waitFor(() => expect(dose()).toHaveValue('9.24'))
    await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(w.route) }), w.eye)
    await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(w.frequency) }), w.once)
    await user.click(within(form).getByRole('button', { name: w.add }))
    await waitFor(() => expect(linesOf(region)).toHaveLength(1))
    expect(asked[0]?.body).toMatchObject({ line: { dose: 9.24, calculation: { perKg: 22_000, unit: 'iu' } } })
  })

  it('a weight a colleague recorded under the open form is a conflict: Refresh, and the dose is worked out from it', async () => {
    const { server, asked, user, region, form, w, dose } = await opened('az', basis)
    await waitFor(() => expect(dose()).toHaveValue('0,42'))
    await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(w.route) }), w.eye)
    await user.selectOptions(within(form).getByRole('combobox', { name: new RegExp(w.frequency) }), w.once)
    server.basis = { ...basis, weight: { kg: 3.9, occurredAt: daysAgo(0), onThisVisit: true } }
    await user.click(within(form).getByRole('button', { name: w.add }))
    await user.click(await screen.findByRole('button', { name: 'Yenilə' }))
    await waitFor(() => expect(dose()).toHaveValue('0,39'))
    await user.click(within(form).getByRole('button', { name: w.add }))
    await waitFor(() => expect(linesOf(region)).toHaveLength(1))
    expect(asked).toHaveLength(2)
    expect(linesOf(region)[0]?.[1]).toContain(`3,9${n}kq × 0,05${n}mq/kq`)
  })

  it('a dose above the maximum warns however it came: rounded up for a tiny patient, or typed', async () => {
    const tiny = { kg: 0.03, occurredAt: daysAgo(0), onThisVisit: true }
    const { user, form, w, perKg, dose } = await opened('az', { ...basis, weight: tiny })
    await waitFor(() => expect(perKg()).toHaveValue('0,05'))
    await user.clear(perKg() as HTMLElement)
    await user.type(perKg() as HTMLElement, '0,1')
    expect(dose()).toHaveValue('0,01')
    expect(within(form).getByText(w.aboveMax)).toBeInTheDocument()
    await user.clear(dose())
    expect(within(form).queryByText(w.aboveMax)).toBeNull()
    await user.type(dose(), '2')
    expect(within(form).getByText(w.aboveMax)).toBeInTheDocument()
  })

  it('Cancel closes the form at the first press, before the dose is typed', async () => {
    const { user, region, form } = await opened('az', noBasis)
    expect(within(form).getByRole('textbox', { name: /^Doza/ })).toHaveFocus()
    await user.click(within(form).getByRole('button', { name: 'İmtina' }))
    expect(within(region).queryByRole('form')).toBeNull()
    expect(within(region).queryByText('Dozanı daxil edin, məsələn 0,5')).toBeNull()
  })
})
