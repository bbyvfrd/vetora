import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type {
  AlertList,
  ClientAccount,
  PatientRecord,
  PatientsFound,
  PhoneLookupResult,
  ProblemList,
  SpeciesList,
  StaffRole,
  Visit,
} from '@vetora/contracts'
import { type Language, languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { i18next, setLanguage } from '../i18n'
import {
  axeOptions,
  meOf,
  problemAnswer,
  quietSchedule,
  type Routes,
  renderApp,
  stubApi,
  violationsOf,
} from '../test-support'
import { aysel, clientOf, dogId, otitis, recordOf } from './patient-test-support'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const me = meOf()
const practicePath = `/api/p/${me.practice.id}`
const reks = recordOf()
const patientPath = `${practicePath}/patients/${reks.id}`

/** The pages' words in each language (the design system glossary and messages, through packages/i18n). */
const words = {
  az: {
    patients: 'Pasiyentlər',
    search: 'Ləqəb, sahib, telefon və ya mikroçip',
    seenLast: 'Son qəbulda olanlar',
    found: 'Tapılan pasiyentlər',
    deceased: 'Ölüb',
    dog: 'İt',
    owes: 'Borc: 58,00 ₼',
    weight: '12,4 kq',
    visits: 'Qəbullar',
    problems: 'Problem siyahısı',
    since: '05.10.2026 tarixindən',
  },
  ru: {
    patients: 'Пациенты',
    search: 'Кличка, владелец, телефон или микрочип',
    seenLast: 'Недавно были на приёме',
    found: 'Найденные пациенты',
    deceased: 'Умер',
    dog: 'Собака',
    owes: 'Долг: 58,00 ₼',
    weight: '12,4 кг',
    visits: 'Приёмы',
    problems: 'Список проблем',
    since: 'С 05.10.2026',
  },
  en: {
    patients: 'Patients',
    search: 'Name, owner, phone or microchip',
    seenLast: 'Seen recently',
    found: 'Patients found',
    deceased: 'Deceased',
    dog: 'Dog',
    owes: 'Balance due: AZN 58.00',
    weight: '12.4 kg',
    visits: 'Visits',
    problems: 'Problem list',
    since: 'Since 5 Oct 2026',
  },
} as const

/** Text as a person reads it: no-break spaces as plain ones. */
const read = (element: HTMLElement) => element.textContent?.replaceAll('\u00a0', ' ')

const seen: PatientsFound = {
  patients: [
    {
      id: reks.id,
      name: 'Reks',
      species: reks.species,
      breed: null,
      sex: 'male',
      lifeStatus: 'deceased',
      owner: aysel,
      lastSeenAt: '2026-10-20T06:00:00.000Z',
    },
  ],
  more: false,
}

const lookup: PhoneLookupResult = {
  phone: '+994501234567',
  clients: [
    { ...aysel, preferredLanguage: 'az', patients: [] },
    { ...aysel, id: '019a3f00-0000-7000-8000-00000000c1e3', firstName: 'Nigar', preferredLanguage: 'az', patients: [] },
  ],
}

type Given = { language?: Language; roles?: StaffRole[]; record?: PatientRecord; routes?: Routes }

/** The API with Reks on record, whom the routes given may change. */
function stubPatient({ language = 'az', roles = ['veterinarian'], record = reks, routes = {} }: Given = {}) {
  return stubApi(fetchMock, {
    'GET /api/me': () => Response.json(meOf({ language, practice: { ...me.practice, roles } })),
    ...quietSchedule(me),
    [`GET ${practicePath}/visits`]: () => Response.json({ day: '2026-10-27', visits: [] }),
    [`GET ${practicePath}/species`]: () =>
      Response.json({
        species: [{ id: dogId, code: 'dog', name: reks.species, clinicallySupported: true, breeds: [] }],
      } satisfies SpeciesList),
    [`POST ${practicePath}/patients/search`]: () => Response.json(seen),
    [`POST ${practicePath}/clients/lookup`]: () => Response.json(lookup),
    [`GET ${patientPath}`]: () => Response.json(record),
    ...routes,
  })
}

/** The If-Match header a change was sent with. */
function matched(method: string, path: string): string | null | undefined {
  const sent = fetchMock.mock.calls.map(([input]) => input as Request)
  return sent.find((request) => request.method === method && request.url.endsWith(path))?.headers.get('if-match')
}

async function openPatient(given: Given = {}) {
  const asked = stubPatient(given)
  const user = userEvent.setup()
  const app = renderApp(`/patients/${reks.id}`)
  await screen.findByRole('heading', { level: 1, name: 'Reks' })
  const pick = async (item: string) => {
    await user.click(screen.getByRole('button', { name: 'Digər əməliyyatlar' }))
    await user.click(screen.getByRole('menuitem', { name: item }))
  }
  return { ...app, user, asked, pick }
}

beforeEach(() => {
  fetchMock.mockReset()
  localStorage.clear()
  dismissToast()
  setLanguage('az')
})

describe('Patients (#84, seam 3)', () => {
  it.each(languages)(
    'in %s: the ones seen last come first, a text is searched in the body, and a row opens the patient; axe finds no violation',
    async (language) => {
      const asked = stubPatient({ language })
      const w = words[language]
      setLanguage(language)
      const user = userEvent.setup()
      const { router } = renderApp('/patients')
      await screen.findByRole('heading', { level: 1, name: w.patients })
      const table = await screen.findByRole('table', { name: w.seenLast })
      expect(within(table).getAllByRole('row')[1]).toHaveTextContent(w.deceased)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await user.type(screen.getByRole('searchbox', { name: w.search }), 'mam')
      await screen.findByRole('table', { name: w.found })
      expect(asked.findLast(({ path }) => path.endsWith('/patients/search'))?.body).toEqual({ text: 'mam' })
      expect(asked.every(({ path }) => !path.includes('mam'))).toBe(true)

      await user.click(within(screen.getByRole('table')).getAllByRole('row')[1] as HTMLElement)
      await screen.findByRole('heading', { level: 1, name: 'Reks' })
      expect(router.state.location.pathname).toBe(`/patients/${reks.id}`)
    },
  )
})

describe('A patient’s page (#84, #85, seam 3)', () => {
  it.each(languages)(
    'in %s: it shows who they are and whose, the problems, the weights, the visits and what is booked; axe finds no violation',
    async (language) => {
      setLanguage(language)
      const w = words[language]
      const alert = { id: otitis.id, kind: 'other', text: 'Tutanda dişləyir' } as const
      const { user } = await openPatient({ language, record: recordOf({ alerts: [alert] }) })
      const page = read(screen.getByRole('main')) ?? ''
      for (const shown of [w.dog, w.weight, w.owes, w.since, 'Otitis externa', 'Əliyev Tural', '031000000000123']) {
        expect(page).toContain(shown)
      }
      const title = screen.getByRole('heading', { level: 1, name: 'Reks' })
      expect(title.parentElement).toHaveTextContent('Tutanda dişləyir')
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

      await user.click(screen.getByRole('tab', { name: w.visits }))
      const visits = screen.getByRole('table', { name: w.visits })
      expect(within(visits).getAllByRole('row')).toHaveLength(3)
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )

  it('CR-6: a problem is added once however often it is tried, and resolved against its version', async () => {
    const resolved = { ...otitis, status: 'resolved', resolvedAt: '2026-10-27T06:00:00.000Z' } as const
    const ids: string[] = []
    let online = false
    const { user, asked } = await openPatient({
      routes: {
        [`PUT ${patientPath}/problems/${otitis.id}/entry`]: () =>
          Response.json({ problems: [resolved] } satisfies ProblemList),
        [`PUT ${patientPath}/problems/*`]: () => (online ? Response.json({ problems: [otitis, resolved] }) : 'offline'),
      },
    })
    const card = screen.getByRole('region', { name: 'Problem siyahısı' })
    await user.click(within(card).getByRole('button', { name: 'Problem əlavə et' }))
    const dialog = screen.getByRole('dialog', { name: 'Problem əlavə et' })
    await user.click(within(dialog).getByRole('button', { name: 'Yadda saxla' }))
    expect(await within(dialog).findByText('Problemin adını yazın')).toBeInTheDocument()
    await user.type(within(dialog).getByRole('textbox', { name: /^Problem/ }), 'Artrit')
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    await user.click(within(dialog).getByRole('button', { name: 'Yadda saxla' }))
    await within(dialog).findByRole('alert')
    online = true
    await user.click(within(dialog).getByRole('button', { name: 'Yadda saxla' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    for (const { method, path, body } of asked) {
      if (method !== 'PUT') continue
      ids.push(path)
      expect(body).toEqual({ title: 'Artrit', note: '', visitId: null })
    }
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(1)

    await user.click(within(card).getAllByRole('button', { name: 'Həll olundu: Otit' })[0] as HTMLElement)
    expect(await within(card).findByText('05.10.2026–27.10.2026')).toBeInTheDocument()
    expect(matched('PUT', '/entry')).toBe('"3"')
    expect(asked.at(-1)?.body).toEqual({ title: 'Otit', note: 'Sol qulaq', status: 'resolved', visitId: null })
  })

  it('a problem a colleague changed first is said, and reading it again shows theirs', async () => {
    let record = reks
    const { user } = await openPatient({
      routes: {
        [`GET ${patientPath}`]: () => Response.json(record),
        [`PUT ${patientPath}/problems/*`]: () => problemAnswer(412, 'The problem changed since it was read'),
      },
    })
    await user.click(screen.getByRole('button', { name: 'Həll olundu: Otit' }))
    const said = await screen.findByRole('alert')
    record = recordOf({ problems: [{ ...otitis, version: 4, title: 'Xroniki otit' }] })
    await user.click(within(said).getByRole('button', { name: 'Yenilə' }))
    expect(await screen.findByText('Xroniki otit')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('an alert is set in words of its kind, and cleared after it is asked', async () => {
    const allergy = { id: otitis.id, kind: 'allergy', text: 'penisillin' } as const
    const lists: AlertList[] = [{ alerts: [] }, { alerts: [allergy] }]
    let alerts: AlertList['alerts'] = []
    const answer = () => {
      alerts = lists.pop()?.alerts ?? []
      return Response.json({ alerts })
    }
    const { user, asked } = await openPatient({
      roles: ['receptionist'],
      routes: {
        [`GET ${patientPath}`]: () => Response.json(recordOf({ alerts })),
        [`PUT ${patientPath}/alerts/*`]: answer,
        [`POST ${patientPath}/alerts/*`]: answer,
      },
    })
    await user.click(screen.getByRole('button', { name: 'Xüsusi qeyd əlavə et' }))
    const dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByRole('textbox'), 'penisillin')
    // Its kind is chosen, never taken for granted.
    await user.click(within(dialog).getByRole('button', { name: 'Yadda saxla' }))
    expect(await within(dialog).findByText('Növünü seçin')).toBeVisible()
    await user.selectOptions(within(dialog).getByRole('combobox'), 'allergy')
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    await user.click(within(dialog).getByRole('button', { name: 'Yadda saxla' }))
    await waitFor(() => expect(screen.getAllByText('Allergiya: penisillin')).toHaveLength(2))
    expect(asked.find(({ method }) => method === 'PUT')?.body).toEqual({ kind: 'allergy', text: 'penisillin' })

    await user.click(screen.getByRole('button', { name: 'Qeydi sil: Allergiya: penisillin' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Qeydi sil' }))
    await waitFor(() => expect(screen.queryByText('Allergiya: penisillin')).toBeNull())
  })

  it('only those who keep the Problem list are offered to change it', async () => {
    await openPatient({ roles: ['receptionist'] })
    const card = screen.getByRole('region', { name: 'Problem siyahısı' })
    expect(within(card).queryAllByRole('button')).toEqual([])
    expect(screen.getByRole('button', { name: 'Xüsusi qeyd əlavə et' })).toBeInTheDocument()
  })

  it('the details are corrected against the version read, and a microchip of another patient is said beside it', async () => {
    let taken = true
    const { user, asked, pick } = await openPatient({
      routes: {
        [`PUT ${patientPath}/details`]: () =>
          taken
            ? Response.json(
                { title: 'Taken', status: 409, errors: [{ path: ['microchipNumber'], code: 'taken' }] },
                { status: 409 },
              )
            : Response.json({ id: reks.id, version: 5 }),
      },
    })
    await pick('Məlumatları redaktə et')
    const drawer = await screen.findByRole('dialog', { name: 'Məlumatları redaktə et' })
    const name = await within(drawer).findByRole('textbox', { name: /^Ad/ })
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    await user.clear(name)
    await user.type(name, 'Reksik')
    await user.type(within(drawer).getByRole('textbox', { name: /^Qeydlər/ }), 'Baytardan qorxur')
    await user.click(within(drawer).getByRole('button', { name: 'Yadda saxla' }))
    expect(await within(drawer).findByText('Bu mikroçip başqa pasiyentdə qeyd olunub')).toBeInTheDocument()
    taken = false
    await user.click(within(drawer).getByRole('button', { name: 'Yadda saxla' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(matched('PUT', '/details')).toBe('"4"')
    expect(asked.findLast(({ method }) => method === 'PUT')?.body).toEqual({
      name: 'Reksik',
      speciesId: dogId,
      breedId: null,
      sex: 'male',
      birthDate: '2020-05-14',
      birthDateIsEstimate: true,
      isNeutered: false,
      colour: 'qara',
      microchipNumber: '031000000000123',
      passportNumber: null,
      notes: 'Baytardan qorxur',
    })
  })

  it('PT-1: the new owner is found by phone, or registered on it; the owner today cannot be chosen again', async () => {
    const { user, asked, pick } = await openPatient({
      routes: { [`PUT ${patientPath}/owners/*`]: () => Response.json({ id: reks.id, version: 5 }) },
    })
    const save = async () => user.click(screen.getByRole('button', { name: 'Yadda saxla' }))
    const find = async () => {
      await pick('Sahibi dəyiş')
      const drawer = await screen.findByRole('dialog', { name: 'Sahibi dəyiş' })
      await user.type(within(drawer).getByRole('textbox', { name: /^Telefon/ }), '0501234567')
      await user.click(within(drawer).getByRole('button', { name: 'Axtar' }))
      return drawer
    }
    const drawer = await find()
    expect(await within(drawer).findByRole('radio', { name: /Məmmədova Aysel/ })).toBeDisabled()
    await save()
    expect(await within(drawer).findByText('Yeni sahibi seçin')).toBeInTheDocument()
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    await user.click(within(drawer).getByRole('radio', { name: /Məmmədova Nigar/ }))
    await save()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const owners = () => asked.filter(({ method }) => method === 'PUT').map(({ body }) => body)
    expect(owners()).toEqual([
      { client: { type: 'existing', id: '019a3f00-0000-7000-8000-00000000c1e3' }, insteadOf: aysel.id },
    ])

    const again = await find()
    await user.click(await within(again).findByRole('radio', { name: 'Yeni müştəri' }))
    await user.type(within(again).getByRole('textbox', { name: /^Ad\b(?! )/ }), 'Orxan')
    await user.type(within(again).getByRole('textbox', { name: /^Soyad/ }), 'Quliyev')
    await save()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(owners()[1]).toEqual({
      client: {
        type: 'new',
        id: expect.any(String),
        firstName: 'Orxan',
        lastName: 'Quliyev',
        patronymic: null,
        preferredLanguage: 'az',
        phone: '0501234567',
      },
      insteadOf: aysel.id,
    })
  })

  it('PT-4: a death is recorded by its day; the page still shows everything, offers no visit, and can take it back', async () => {
    let record = reks
    const { user, asked, pick } = await openPatient({
      routes: {
        [`GET ${patientPath}`]: () => Response.json(record),
        [`PUT ${patientPath}/life`]: (body) => {
          const { deceasedOn } = body as { deceasedOn: string | null }
          record = recordOf({ version: record.version + 1, deceasedOn, lifeStatus: deceasedOn ? 'deceased' : 'alive' })
          return Response.json({ id: reks.id, version: record.version })
        },
      },
    })
    await pick('Ölmüş kimi qeyd et')
    const dialog = screen.getByRole('dialog', { name: 'Pasiyent ölmüş kimi qeyd edilsin?' })
    const day = within(dialog).getByRole('textbox', { name: /^Ölüm tarixi/ })
    await user.clear(day)
    await user.type(day, '20.10.2026')
    await user.click(within(dialog).getByRole('button', { name: 'Ölmüş kimi qeyd et' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(asked.findLast(({ method }) => method === 'PUT')?.body).toEqual({ deceasedOn: '2026-10-20' })
    expect(await screen.findByText('Ölüb')).toBeInTheDocument()
    expect(screen.getByText('Otitis externa', { exact: false })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Yeni qəbul' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Yeni randevu' })).toBeNull()

    await pick('Ölüm qeydini ləğv et')
    expect(await screen.findByRole('button', { name: 'Yeni randevu' })).toBeInTheDocument()
    expect(asked.findLast(({ method }) => method === 'PUT')?.body).toEqual({ deceasedOn: null })
  })

  it.each(languages)('in %s: each form of the page is named and labelled; axe finds no violation', async (language) => {
    setLanguage(language)
    const t = i18next.t
    const { user } = await openPatient({
      language,
      roles: ['manager', 'veterinarian'],
      record: recordOf({ deceasedOn: null, alerts: [{ id: otitis.id, kind: 'contagious', text: 'parvovirus' }] }),
    })
    const checked = async (title: string) => {
      const dialog = await screen.findByRole('dialog', { name: title })
      await waitFor(() => expect(within(dialog).queryAllByText(t('field.required'))).toEqual([]))
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
      await user.click(within(dialog).getByRole('button', { name: t('action.close') }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    }
    const pick = async (item: string) => {
      await user.click(screen.getByRole('button', { name: t('patient.more') }))
      await user.click(screen.getByRole('menuitem', { name: item }))
    }
    await pick(t('patient.edit'))
    await screen.findByRole('textbox', { name: new RegExp(`^${t('patient.passportNumber')}`) })
    await checked(t('patient.edit'))
    await pick(t('patient.newOwner'))
    await checked(t('patient.newOwner'))
    await pick(t('patient.recordDeath'))
    await checked(t('confirm.death.title'))
    await user.click(screen.getByRole('button', { name: t('problem.add') }))
    await checked(t('problem.add'))
    await user.click(screen.getByRole('button', { name: `${t('action.edit')}: Otit` }))
    await checked(t('problem.edit'))
    await user.click(screen.getByRole('button', { name: t('alert.add') }))
    await checked(t('alert.add'))
    await user.click(screen.getByRole('button', { name: new RegExp(`^${t('confirm.alertClear.button')}`) }))
    await checked(t('confirm.alertClear.title'))
  })

  it('PT-4: a death before the birth, and a birth after the death, are said beside the date', async () => {
    const dead = recordOf({ lifeStatus: 'deceased', deceasedOn: '2026-10-20' })
    const { user, asked, pick } = await openPatient()
    await pick('Ölmüş kimi qeyd et')
    const day = screen.getByRole('textbox', { name: /^Ölüm tarixi/ })
    await user.clear(day)
    await user.type(day, '13.05.2020')
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Ölmüş kimi qeyd et' }))
    expect(await screen.findByText('Ölüm tarixi doğum tarixindən əvvəl və ya gələcəkdə ola bilməz')).toBeInTheDocument()
    expect(asked.some(({ method }) => method === 'PUT')).toBe(false)
    cleanup()

    const again = await openPatient({ record: dead })
    await again.pick('Məlumatları redaktə et')
    const born = await screen.findByRole('textbox', { name: /^Doğum tarixi/ })
    await again.user.clear(born)
    await again.user.type(born, '21.10.2026')
    await again.user.tab()
    expect(await screen.findByText('Doğum tarixi ölüm tarixindən sonra ola bilməz')).toBeInTheDocument()
  })

  it('a death that could not be taken back is said on whichever tab is open', async () => {
    const { user, pick } = await openPatient({
      record: recordOf({ lifeStatus: 'deceased', deceasedOn: '2026-10-20' }),
      routes: { [`PUT ${patientPath}/life`]: () => problemAnswer(412, 'The patient changed since they were read') },
    })
    await user.click(screen.getByRole('tab', { name: 'Qəbullar' }))
    await pick('Ölüm qeydini ləğv et')
    expect(await screen.findByRole('alert')).toBeInTheDocument()
  })

  it('a problem resolved keeps the keyboard on its button, and what is typed is not lost to a stray Escape', async () => {
    const resolved = { ...otitis, status: 'resolved', resolvedAt: '2026-10-27T06:00:00.000Z' } as const
    const { user } = await openPatient({
      routes: {
        [`PUT ${patientPath}/problems/*`]: () => Response.json({ problems: [resolved] } satisfies ProblemList),
      },
    })
    await user.click(screen.getByRole('button', { name: 'Həll olundu: Otit' }))
    expect(await screen.findByRole('button', { name: 'Yenidən aç: Otit' })).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Problem əlavə et' }))
    await user.type(within(screen.getByRole('dialog')).getByRole('textbox', { name: /^Problem/ }), 'Artrit')
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('PT-4: a booking of somebody who has died meanwhile says so', async () => {
    const { user, router } = await openPatient({
      roles: ['receptionist'],
      routes: {
        [`PUT ${practicePath}/arrivals/*`]: () =>
          Response.json(
            { title: 'Dead', status: 409, errors: [{ path: ['patient'], code: 'deceased' }] },
            { status: 409 },
          ),
      },
    })
    await router.navigate({ to: '/visits/new', search: { patient: reks.id } })
    await user.click(await screen.findByRole('button', { name: 'Növbəyə əlavə et' }))
    expect(await screen.findByText('Bu pasiyent ölüb kimi qeyd olunub')).toBeInTheDocument()
  })

  it('a visit and an appointment started here are for this patient, until somebody else is picked', async () => {
    const { user, router } = await openPatient({ roles: ['receptionist'] })
    await user.click(screen.getByRole('button', { name: 'Yeni qəbul' }))
    await screen.findByRole('heading', { level: 1, name: 'Yeni qəbul' })
    const picked = await screen.findByRole('region', { name: 'Pasiyent' })
    expect(picked).toHaveTextContent('Reks · Məmmədova Aysel')
    await user.click(within(picked).getByRole('button', { name: 'Dəyiş' }))
    expect(await screen.findByRole('textbox', { name: /^Telefon/ })).toBeInTheDocument()

    await router.navigate({ to: '/schedule/new', search: { patient: reks.id } })
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Pasiyent' })).toHaveTextContent('Reks · Məmmədova Aysel'),
    )
  })

  it('a patient that cannot be read says so and is asked for again', async () => {
    let there = false
    stubPatient({
      routes: { [`GET ${patientPath}`]: () => (there ? Response.json(reks) : problemAnswer(500, 'Broken')) },
    })
    renderApp(`/patients/${reks.id}`)
    const said = await screen.findByRole('alert')
    there = true
    await userEvent.setup().click(within(said).getByRole('button'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Reks' })).toBeInTheDocument()
  })
})

describe('Where a patient is met (#84, seam 3)', () => {
  const visitPath = `${practicePath}/visits/019a3f00-0000-7000-8000-0000000000f1`
  const visit: Visit = {
    id: '019a3f00-0000-7000-8000-0000000000f1',
    status: 'draft',
    version: 1,
    startedAt: '2026-10-27T05:05:00.000Z',
    finalisedAt: null,
    veterinarian: { id: me.id, displayName: me.displayName },
    patient: { ...reks, alerts: [{ id: otitis.id, kind: 'contagious', text: 'parvovirus' }] },
    owner: { ...aysel, balance: null },
    note: { reasonForVisit: '', anamnesis: '', examination: '', diagnosis: '', treatment: '', recommendations: '' },
    diagnoses: [],
    amendments: [],
  }

  it('CR-6: the visit shows the alerts beside the name and the Problem list, and a problem resolved there names the visit', async () => {
    const asked = stubPatient({
      routes: {
        [`GET ${visitPath}`]: () => Response.json(visit),
        [`GET ${visitPath}/observations`]: () => Response.json({ observations: [] }),
        [`PUT ${patientPath}/problems/*`]: () => Response.json({ problems: [] } satisfies ProblemList),
      },
    })
    renderApp(`/visits/${visit.id}`)
    const title = await screen.findByRole('heading', { level: 1, name: 'Reks' })
    expect(title.parentElement).toHaveTextContent('Yoluxucu: parvovirus')
    const card = await screen.findByRole('region', { name: 'Problem siyahısı' })
    expect(within(card).getByRole('link', { name: 'Pasiyentin kartını aç' })).toHaveAttribute(
      'href',
      `/patients/${reks.id}`,
    )
    await userEvent.setup().click(await within(card).findByRole('button', { name: 'Həll olundu: Otit' }))
    expect(await within(card).findByText('Problem yoxdur')).toBeInTheDocument()
    expect(asked.find(({ method }) => method === 'PUT')?.body).toMatchObject({ status: 'resolved', visitId: visit.id })
  })
})

describe('A client’s animals and details (#85, seam 3)', () => {
  const account: ClientAccount = {
    client: aysel,
    balanceMinor: 0,
    debt: { unpaid: [], prepaymentMinor: 0, held: [], currency: 'AZN' },
    entries: [],
  }
  const clientPath = `${practicePath}/clients/${aysel.id}`

  it('the animals are listed, the dead marked, each opening its page; the name and phone are corrected against the version', async () => {
    let client = clientOf()
    const asked = stubPatient({
      roles: ['receptionist'],
      routes: {
        [`GET ${clientPath}/account`]: () => Response.json(account),
        [`GET ${clientPath}`]: () => Response.json(client),
        [`PUT ${clientPath}/details`]: (body) => {
          client = { ...client, ...(body as object), version: 3 }
          return Response.json(client)
        },
      },
    })
    const user = userEvent.setup()
    const { router } = renderApp(`/clients/${aysel.id}`)
    const animals = await screen.findByRole('region', { name: 'Pasiyentlər' })
    expect(animals).toHaveTextContent('Reks · İt')
    expect(animals).toHaveTextContent('Məstan · Pişik Ölüb')
    await user.click(screen.getByRole('button', { name: 'Redaktə et' }))
    const dialog = screen.getByRole('dialog', { name: 'Müştərinin məlumatlarını redaktə et' })
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    const phone = within(dialog).getByRole('textbox', { name: /^Telefon/ })
    await user.clear(phone)
    await user.type(phone, '12')
    await user.click(within(dialog).getByRole('button', { name: 'Yadda saxla' }))
    expect(phone).toBeInvalid()
    expect(asked.some(({ method }) => method === 'PUT')).toBe(false)
    await user.clear(phone)
    await user.type(phone, '0557654321')
    await user.click(within(dialog).getByRole('button', { name: 'Yadda saxla' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(matched('PUT', '/details')).toBe('"2"')
    expect(asked.find(({ method }) => method === 'PUT')?.body).toEqual({
      firstName: 'Aysel',
      lastName: 'Məmmədova',
      patronymic: null,
      phone: '0557654321',
      preferredLanguage: 'az',
    })
    await user.click(within(animals).getByRole('link', { name: 'Reks' }))
    await screen.findByRole('heading', { level: 1, name: 'Reks' })
    expect(router.state.location.pathname).toBe(`/patients/${reks.id}`)
  })
})
