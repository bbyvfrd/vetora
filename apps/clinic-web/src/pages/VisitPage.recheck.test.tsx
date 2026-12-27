import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DueItem, RecheckChange, StaffRole } from '@vetora/contracts'
import { languages } from '@vetora/i18n'
import { dismissToast, formatDate } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { i18next, setLanguage } from '../i18n'
import { type Answer, axeOptions, meOf, problemAnswer, renderApp, violationsOf } from '../test-support'
import { daysAfter, practiceToday } from '../time'
import { stubPrescriptionApi, visitId, visitPath } from './prescription-test-support'

/** The recheck a visit asks for, on the visit page (#93; spec #90, story 10), seam 3. */

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const t = (key: string) => i18next.t(key as 'action.save')
const today = practiceToday(meOf().practice.timeZone)
const inTen = daysAfter(today, 10)
const typed = (day: string, language: string) =>
  day
    .split('-')
    .reverse()
    .join(language === 'en' ? '/' : '.')
const recheck: DueItem = {
  id: '019a3f00-0000-7000-8000-000000000f01',
  version: 1,
  protocol: null,
  recheck: { visitId, reason: 'Tikişlər' },
  dueOn: inTen,
  status: 'due',
  handled: null,
  appointment: null,
}

/** The visit page with the recheck the server holds, changed as the page asks. */
async function opened({
  language = 'en',
  role = 'veterinarian',
  held = null,
  refuse,
  read,
}: {
  language?: (typeof languages)[number]
  role?: StaffRole
  held?: DueItem | null
  refuse?: () => Answer | undefined
  /** An answer in place of the recheck as it is read. */
  read?: () => Answer | undefined
} = {}) {
  setLanguage(language)
  const me = meOf()
  stubPrescriptionApi(fetchMock, [], { ...me, language, practice: { ...me.practice, roles: [role] } })
  const sent: RecheckChange[] = []
  const against: (string | null)[] = []
  let now = held
  const routed = fetchMock.getMockImplementation() as typeof fetch
  fetchMock.mockImplementation(async (input, init) => {
    const request = input as Request
    if (new URL(request.url).pathname !== `${visitPath}/recheck`) return routed(input, init)
    if (request.method === 'PUT') {
      const change: RecheckChange = await request.json()
      sent.push(change)
      against.push(request.headers.get('if-match'))
      const refused = refuse?.()
      if (refused) return refused as Response
      const { dueOn, reason } = change.recheck ?? {}
      now = dueOn ? { ...recheck, dueOn, recheck: { visitId, reason: reason || null } } : null
    }
    return (read?.() as Response | undefined) ?? Response.json({ recheck: now })
  })
  renderApp(`/visits/${visitId}`)
  await screen.findByRole('region', { name: t('visit.note') })
  return { sent, against, user: userEvent.setup() }
}
const card = () => screen.findByRole('region', { name: t('recheck.title') })

describe('the recheck on the visit page (#93, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    dismissToast()
  })

  it.each(languages)('%s: it is set by when and what for, changed, and taken off', async (language) => {
    const { sent, against, user } = await opened({ language })
    await user.click(await within(await card()).findByRole('button', { name: t('recheck.set') }))
    const dialog = async () => within(await screen.findByRole('dialog', { name: t('recheck.title') }))
    const field = async (key: string) => (await dialog()).getByRole('textbox', { name: new RegExp(`^${t(key)}`) })
    const save = async () => user.click((await dialog()).getByRole('button', { name: t('action.save') }))
    await save()
    expect(await (await dialog()).findByText(t('field.required'))).toBeInTheDocument()
    await user.type(await field('recheck.dueOn'), `${typed(daysAfter(today, -1), language)}{Tab}`)
    expect(await (await dialog()).findByText(t('field.dayPast'))).toBeInTheDocument()
    await user.clear(await field('recheck.dueOn'))
    await user.type(await field('recheck.dueOn'), `${typed(inTen, language)}{Tab}`)
    await user.type(await field('recheck.reason'), 'Tikişlər')
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    await save()
    expect(await screen.findByText(t('toast.recheck.saved'))).toBeInTheDocument()
    expect(await card()).toHaveTextContent(formatDate(inTen).replaceAll('\u00a0', ' '))
    expect(await card()).toHaveTextContent('Tikişlər')

    await user.click(within(await card()).getByRole('button', { name: `${t('action.edit')}: ${t('recheck.title')}` }))
    expect(await field('recheck.dueOn')).toHaveValue(typed(inTen, language))
    await user.click((await dialog()).getByRole('button', { name: t('recheck.remove') }))
    expect(await screen.findByText(t('toast.recheck.removed'))).toBeInTheDocument()
    expect(await within(await card()).findByText(t('empty.recheck.title'))).toBeInTheDocument()
    expect(sent).toEqual([{ recheck: { dueOn: inTen, reason: 'Tikişlər' } }, { recheck: null }])
    expect(against).toEqual([null, '"1"'])
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  })

  it('one booked says for when; the front desk reads it, and nothing where none is set', async () => {
    const appointment = { id: recheck.id, startsAt: '2027-01-05T06:30:00.000Z' }
    await opened({ role: 'receptionist', held: { ...recheck, status: 'booked', appointment } })
    const region = await card()
    await waitFor(() => expect(region).toHaveTextContent(/5\sJan\s2027, 10:30/))
    expect(region).toHaveTextContent('Booked')
    expect(within(region).queryByRole('button')).toBeNull()
  })

  it('PT-4: the dead need none, and the dialog says why', async () => {
    const { user } = await opened({
      held: recheck,
      refuse: () =>
        Response.json(
          { title: 'x', status: 409, errors: [{ path: ['patient'], code: 'deceased', message: 'x' }] },
          { status: 409 },
        ),
    })
    await user.click(await within(await card()).findByRole('button', { name: 'Edit: Recheck' }))
    const dialog = within(await screen.findByRole('dialog'))
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    expect(await dialog.findByText(t('error.deceased.title'))).toBeInTheDocument()
  })

  it('changed by a colleague meanwhile, it is read again and what was typed stays', async () => {
    let first = true
    const { against, user } = await opened({
      held: recheck,
      refuse: () => {
        const stale = first
        first = false
        return stale ? problemAnswer(412, 'Stale') : undefined
      },
      read: () => (first ? undefined : (Response.json({ recheck: { ...recheck, version: 5 } }) as Response)),
    })
    await user.click(await within(await card()).findByRole('button', { name: 'Edit: Recheck' }))
    const dialog = within(await screen.findByRole('dialog'))
    await user.type(dialog.getByRole('textbox', { name: /^What for/ }), ' x')
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await user.click(await dialog.findByRole('button', { name: t('error.conflict.button') }))
    await waitFor(() => expect(dialog.queryByText(t('error.conflict.title'))).toBeNull())
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(against).toEqual(['"1"', '"5"']))
  })

  it('unread, it is asked for again', async () => {
    let lost = true
    const { user } = await opened({ held: recheck, read: () => (lost ? problemAnswer(500, 'Broken') : undefined) })
    const again = await within(await card()).findByRole('button', { name: 'Try again' })
    lost = false
    await user.click(again)
    await waitFor(async () => expect(await card()).toHaveTextContent('Tikişlər'))
  })
})
