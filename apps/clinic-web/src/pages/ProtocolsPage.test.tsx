import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { NewProtocol, ProtocolChange, Protocols, StaffRole } from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { dismissToast, formatCount } from '@vetora/ui'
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

/**
 * The clinic's protocols (#92; spec #90, story 6; PT-3), seam 3: listed by species, one added and one changed against
 * the version that was read, in each language; for a vet or a manager alone.
 */

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const me = meOf()
const practicePath = `/api/p/${me.practice.id}`
const path = `${practicePath}/preventive/protocols`
const [dog, cat] = ['019a3f00-0000-7000-8000-000000000101', '019a3f00-0000-7000-8000-000000000102'] as const
const species = [
  { id: dog, code: 'dog', name: { az: 'İt', ru: 'Собака', en: 'Dog' }, clinicallySupported: true, breeds: [] },
  { id: cat, code: 'cat', name: { az: 'Pişik', ru: 'Кошка', en: 'Cat' }, clinicallySupported: true, breeds: [] },
]
const rabies: Protocols['protocols'][number] = {
  id: '019a3f00-0000-7000-8000-000000000d01',
  speciesId: cat,
  kind: 'vaccine',
  name: { az: 'Quduzluq', ru: 'Бешенство', en: 'Rabies' },
  interval: { days: 365, young: null },
  active: true,
  version: 3,
}
const deworming: Protocols['protocols'][number] = {
  id: '019a3f00-0000-7000-8000-000000000d02',
  speciesId: dog,
  kind: 'deworming',
  name: { az: 'Dehelmintizasiya', ru: 'Дегельминтизация', en: 'Deworming' },
  interval: { days: 90, young: { untilWeeks: 26, days: 30 } },
  active: false,
  version: 1,
}

type Change = (body: unknown) => Answer
const refused: Change = () => problemAnswer(404, 'Not found')

async function opened(
  language: Language,
  { role = 'veterinarian', add = refused, change = refused }: { role?: StaffRole; add?: Change; change?: Change } = {},
) {
  setLanguage(language)
  const asked = stubApi(fetchMock, {
    'GET /api/me': () => Response.json(meOf({ language, practice: { ...me.practice, roles: [role] } })),
    ...quietSchedule(me),
    [`GET ${practicePath}/visits`]: () => Response.json({ day: '2026-10-27', visits: [] }),
    [`GET ${practicePath}/species`]: () => Response.json({ species }),
    [`GET ${path}`]: () => Response.json({ protocols: [rabies, deworming] }),
    [`PUT ${path}/${rabies.id}/entry`]: change,
    [`PUT ${path}/*`]: add,
  })
  renderApp('/due/protocols')
  return { asked, user: userEvent.setup() }
}
const t = (key: string) => i18next.t(key as 'action.save')
const days = (count: number) => formatCount(count, i18next.t('count.day', { returnObjects: true }))
const rows = () =>
  within(screen.getByRole('table', { name: t('protocol.title') }))
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole('cell')
        .slice(0, 5)
        .map((cell) => cell.textContent),
    )

describe('the protocols (#92, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    dismissToast()
  })

  it.each(languages)('%s: they stand by species, and a new one is added', async (language) => {
    const { asked, user } = await opened(language, { add: () => Response.json({ protocols: [rabies] }) })
    await screen.findByRole('table', { name: t('protocol.title') })
    const named = (item: typeof rabies, animal: (typeof species)[number]) => [
      animal.name[language],
      t(`protocol.kind.${item.kind}`),
      item.name[language],
    ]
    expect(rows()).toEqual([
      [
        ...named(deworming, species[0] as (typeof species)[number]),
        `${days(90)}${i18next.t('protocol.whileYoung', { weeks: formatCount(26, i18next.t('count.weekUntil', { returnObjects: true })), days: days(30) })}`,
        t('answer.no'),
      ],
      [...named(rabies, species[1] as (typeof species)[number]), days(365), t('answer.yes')],
    ])
    await user.click(screen.getByRole('button', { name: t('protocol.add') }))
    const dialog = within(await screen.findByRole('dialog', { name: t('protocol.add') }))
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    const field = (key: string) => dialog.getByRole('textbox', { name: new RegExp(`^${t(key)}`) })
    const save = () => user.click(dialog.getByRole('button', { name: t('action.save') }))
    await user.type(field('protocol.youngUntil'), '16')
    await save()
    // The two of a young animal go together, and the rest is asked for.
    for (const key of ['field.required', 'field.protocolName'] as const) {
      expect(await dialog.findByText(t(key)), key).toBeInTheDocument()
    }
    expect(dialog.getAllByText(t('field.interval'))).toHaveLength(1)
    await user.selectOptions(dialog.getByRole('combobox', { name: new RegExp(t('patient.species')) }), cat)
    await user.type(field('protocol.name'), 'FeLV')
    await user.type(field('protocol.interval'), '365')
    await save()
    expect(await dialog.findByText(t('field.interval'))).toBeInTheDocument()
    await user.type(field('protocol.youngInterval'), '21')
    await save()
    expect(await screen.findByText(t('toast.protocol.saved'))).toBeInTheDocument()
    expect(asked.find(({ method }) => method === 'PUT')?.body).toEqual({
      speciesId: cat,
      kind: 'vaccine',
      name: { az: null, ru: null, en: null, [language]: 'FeLV' },
      interval: { days: 365, young: { untilWeeks: 16, days: 21 } },
    } satisfies NewProtocol)
    expect(rows()).toHaveLength(1)
  })

  it('one is changed against the version read, its other names kept; changed by a colleague, it is read again', async () => {
    let stale = true
    const { asked, user } = await opened('en', {
      change: () => (stale ? problemAnswer(412, 'The protocol changed') : Response.json({ protocols: [deworming] })),
    })
    const open = async () => {
      await user.click(await screen.findByRole('button', { name: 'Edit: Rabies' }))
      return within(await screen.findByRole('dialog', { name: 'Edit protocol' }))
    }
    let dialog = await open()
    await user.click(dialog.getByRole('switch', { name: 'In use' }))
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await user.click(await dialog.findByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    stale = false
    dialog = await open()
    const interval = dialog.getByRole('textbox', { name: /^Until the next, days/ })
    await user.clear(interval)
    await user.type(interval, '730')
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await screen.findByText('Protocol saved')
    expect(asked.filter(({ method }) => method === 'PUT').at(-1)?.body).toEqual({
      name: rabies.name,
      interval: { days: 730, young: null },
      active: true,
    } satisfies ProtocolChange)
    const sent = fetchMock.mock.calls.map(([input]) => input as Request).filter(({ method }) => method === 'PUT')
    expect(sent.map(({ headers }) => headers.get('if-match'))).toEqual(['"3"', '"3"'])
  })

  it('is not a receptionist’s: the address leads back', async () => {
    const { asked } = await opened('en', { role: 'receptionist' })
    await waitFor(() => expect(asked.some(({ path }) => path.endsWith('/visits'))).toBe(true))
    expect(asked.some(({ path }) => path.endsWith('/protocols'))).toBe(false)
  })
})
