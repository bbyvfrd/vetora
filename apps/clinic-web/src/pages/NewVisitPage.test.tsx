import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PhoneLookupResult, SpeciesList } from '@vetora/contracts'
import { languages } from '@vetora/i18n'
import { dismissToast } from '@vetora/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setLanguage } from '../i18n'
import {
  type Answer,
  type Asked,
  axeOptions,
  meOf,
  problemAnswer,
  quietSchedule,
  renderApp,
  stubApi,
  violationsOf,
} from '../test-support'

const fetchMock = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})

const me = meOf()
const practicePath = `/api/p/${me.practice.id}`
const dog = '019a3f00-0000-7000-8000-0000000000d1'
const cat = '019a3f00-0000-7000-8000-0000000000c1'
const species: SpeciesList = {
  species: [
    { id: dog, code: 'dog', name: { az: 'İt', ru: 'Собака', en: 'Dog' }, clinicallySupported: true, breeds: [] },
    { id: cat, code: 'cat', name: { az: 'Pişik', ru: 'Кошка', en: 'Cat' }, clinicallySupported: true, breeds: [] },
  ],
}
const aysel = {
  id: '019a3f00-0000-7000-8000-00000000c1e1',
  firstName: 'Aysel',
  lastName: 'Məmmədova',
  patronymic: null,
  preferredLanguage: 'az' as const,
  patients: [
    {
      id: '019a3f00-0000-7000-8000-0000000000e1',
      name: 'Şəkər',
      speciesId: cat,
      breedId: null,
      sex: 'female' as const,
      lifeStatus: 'alive' as const,
    },
  ],
}

/** The New visit page's words in each language, from the design system glossary and messages through packages/i18n. */
const words = {
  az: {
    title: 'Yeni qəbul',
    phone: 'Telefon',
    search: 'Axtar',
    client: 'Müştəri',
    patient: 'Pasiyent',
    firstName: 'Ad',
    lastName: 'Soyad',
    patronymic: 'Ata adı',
    preferredLanguage: 'Ünsiyyət dili',
    patientName: 'Ad',
    species: 'Növ',
    breed: 'Cins',
    sex: 'Cinsiyyət',
    neutered: 'Qısırlaşdırılıb',
    colour: 'Rəng',
    microchip: 'Mikroçip nömrəsi',
    save: 'Yadda saxla',
    saved: 'Pasiyent yadda saxlanıldı',
    male: 'Erkək',
    formCheck: 'İşarələnmiş sahələri yoxlayın',
    required: 'Bu sahəni doldurun',
    clients: 'Müştərilər',
    cat: 'Pişik',
    newPatient: 'Yeni pasiyent',
    newClient: 'Yeni müştəri',
    queue: 'Növbə',
    emergency: 'Təcili',
    add: 'Növbəyə əlavə et',
  },
  ru: {
    title: 'Новый приём',
    phone: 'Телефон',
    search: 'Найти',
    client: 'Клиент',
    patient: 'Пациент',
    firstName: 'Имя',
    lastName: 'Фамилия',
    patronymic: 'Отчество',
    preferredLanguage: 'Язык общения',
    patientName: 'Кличка',
    species: 'Вид',
    breed: 'Порода',
    sex: 'Пол',
    neutered: 'Стерилизация',
    colour: 'Окрас',
    microchip: 'Номер микрочипа',
    save: 'Сохранить',
    saved: 'Пациент сохранён',
    male: 'Самец',
    formCheck: 'Проверьте отмеченные поля',
    required: 'Заполните это поле',
    clients: 'Клиенты',
    cat: 'Кошка',
    newPatient: 'Новый пациент',
    newClient: 'Новый клиент',
    queue: 'Очередь',
    emergency: 'Экстренный',
    add: 'Добавить в очередь',
  },
  en: {
    title: 'New visit',
    phone: 'Phone',
    search: 'Search',
    client: 'Client',
    patient: 'Patient',
    firstName: 'First name',
    lastName: 'Last name',
    patronymic: 'Patronymic',
    preferredLanguage: 'Preferred language',
    patientName: 'Name',
    species: 'Species',
    breed: 'Breed',
    sex: 'Sex',
    neutered: 'Neutered',
    colour: 'Colour',
    microchip: 'Microchip number',
    save: 'Save',
    saved: 'Patient saved',
    male: 'Male',
    formCheck: 'Check the marked fields',
    required: 'Fill in this field',
    clients: 'Clients',
    cat: 'Cat',
    newPatient: 'New patient',
    newClient: 'New client',
    queue: 'Queue',
    emergency: 'Emergency',
    add: 'Add to queue',
  },
} as const

type Stub = {
  lookup?: (body: unknown) => Answer
  register?: (body: unknown) => Answer
  breed?: (body: unknown) => Answer
  start?: (body: unknown) => Answer
  arrive?: (body: unknown) => Answer
}

/** The API New visit talks to, and the pages it leads to: Today, a started visit (refused, as it is not here). */
function stubPractice({ lookup, register, breed, start, arrive }: Stub = {}, who = me) {
  const empty: PhoneLookupResult = { phone: '+994501234567', clients: [] }
  return stubApi(fetchMock, {
    'GET /api/me': () => Response.json(who),
    ...quietSchedule(who),
    [`PUT ${practicePath}/arrivals/*`]: arrive ?? (() => Response.json({ id: who.id })),
    [`GET ${practicePath}/visits`]: () => Response.json({ day: '2026-10-27', visits: [] }),
    [`PUT ${practicePath}/visits/*`]:
      start ??
      // The page opens the visit by the id it sent in the path, so the ones answered here are never read.
      (() => Response.json({ clientId: aysel.id, patientId: aysel.id, visitId: aysel.id })),
    [`GET ${practicePath}/visits/*`]: () => problemAnswer(500, 'Internal server error'),
    [`GET ${practicePath}/species`]: () => Response.json(species),
    [`POST ${practicePath}/clients/lookup`]: lookup ?? (() => Response.json(empty)),
    [`PUT ${practicePath}/registrations`]:
      register ??
      ((body) => {
        const sent = body as { client: { id: string }; patient: { id: string } }
        return Response.json({ clientId: sent.client.id, patientId: sent.patient.id })
      }),
    [`PUT ${practicePath}/breeds/*`]: breed ?? (() => problemAnswer(500, 'Internal server error')),
  })
}

/** The location header each practice request carried, as the API reads it. */
function locationHeaders(): (string | null)[] {
  return fetchMock.mock.calls
    .map(([input]) => input)
    .filter(
      (input): input is Request => input instanceof Request && new URL(input.url).pathname.startsWith(practicePath),
    )
    .map((request) => request.headers.get('vetora-location'))
}

async function openNewVisit(language: keyof typeof words = 'az') {
  renderApp('/visits/new')
  return screen.findByRole('heading', { level: 1, name: words[language].title })
}

async function searchPhone(phone: string, language: keyof typeof words = 'az') {
  const user = userEvent.setup()
  await user.type(screen.getByRole('textbox', { name: words[language].phone }), phone)
  await user.click(screen.getByRole('button', { name: words[language].search }))
}

/** The client fields of an unknown number, filled in Azerbaijani. */
async function fillClient(section: HTMLElement) {
  const user = userEvent.setup()
  await user.type(within(section).getByRole('textbox', { name: 'Ad' }), 'Rəşad')
  await user.type(within(section).getByRole('textbox', { name: 'Soyad' }), 'Əliyev')
  await user.type(within(section).getByRole('textbox', { name: 'Ata adı' }), 'Kamal oğlu')
}

/** The patient fields, filled in Azerbaijani: a male dog, neutered, black, with a microchip. */
async function fillPatient(section: HTMLElement) {
  const user = userEvent.setup()
  await user.type(within(section).getByRole('textbox', { name: 'Ad' }), 'Bəbir')
  await user.selectOptions(within(section).getByRole('combobox', { name: 'Növ' }), dog)
  await user.click(within(section).getByRole('radio', { name: 'Erkək' }))
  await user.click(within(section).getByRole('radio', { name: 'Bəli' }))
  await user.type(within(section).getByRole('textbox', { name: 'Rəng' }), 'Qara')
  await user.type(within(section).getByRole('textbox', { name: 'Mikroçip nömrəsi' }), '643094100123456')
}

const section = (name: string) => screen.getByRole('region', { name })

describe('New visit: find or register the client and the pet (#21, seam 3)', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    localStorage.clear()
    setLanguage('az')
    dismissToast()
  })

  it("is Today's primary action, which a groomer does not see (story 72)", async () => {
    stubPractice()
    const { router } = renderApp('/')

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Yeni qəbul' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Yeni qəbul' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/visits/new')
  })

  it('shows no New visit to a groomer', async () => {
    stubPractice({}, meOf({ practice: { ...me.practice, roles: ['groomer'] } }))
    renderApp('/')

    expect(await screen.findByRole('heading', { level: 1, name: 'Bu gün' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Yeni qəbul' })).toBeNull()
  })

  it('opens the client and pet fields for an unknown phone; Save registers both with new ids at the default location, shows the toast and selects the new patient (stories 23 to 25)', async () => {
    const asked = stubPractice()
    renderApp('/visits/new')
    await screen.findByRole('heading', { level: 1, name: 'Yeni qəbul' })

    await searchPhone('050 123 45 67')
    await fillClient(await screen.findByRole('region', { name: 'Müştəri' }))
    await fillPatient(section('Pasiyent'))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Yadda saxla' }))

    expect(await screen.findByText('Pasiyent yadda saxlanıldı')).toBeInTheDocument()
    expect(section('Pasiyent')).toHaveTextContent('Bəbir · Əliyev Rəşad Kamal oğlu')
    expect(screen.getByRole('region', { name: 'Növbə' })).toBeInTheDocument()
    expect(asked.find((request) => request.path === `${practicePath}/clients/lookup`)?.body).toEqual({
      phone: '050 123 45 67',
    })
    const registration = asked.find((request) => request.path === `${practicePath}/registrations`)
    expect(registration?.method).toBe('PUT')
    expect(registration?.body).toEqual({
      client: {
        type: 'new',
        id: expect.stringMatching(/^[0-9a-f-]{8}-[0-9a-f]{4}-7/),
        firstName: 'Rəşad',
        lastName: 'Əliyev',
        patronymic: 'Kamal oğlu',
        phone: '050 123 45 67',
        preferredLanguage: 'az',
      },
      patient: {
        type: 'new',
        id: expect.stringMatching(/^[0-9a-f-]{8}-[0-9a-f]{4}-7/),
        name: 'Bəbir',
        speciesId: dog,
        breedId: null,
        sex: 'male',
        birthDate: null,
        birthDateIsEstimate: false,
        isNeutered: true,
        colour: 'Qara',
        microchipNumber: '643094100123456',
      },
    })
    expect(locationHeaders().every((location) => location === me.locations[0]?.id)).toBe(true)
    expect(locationHeaders().length).toBeGreaterThanOrEqual(3)
  })

  it('a date of birth that is not a day is not dropped: nothing is saved until it is mended', async () => {
    const asked = stubPractice()
    await openNewVisit()
    await searchPhone('050 123 45 67')
    await fillClient(await screen.findByRole('region', { name: 'Müştəri' }))
    await fillPatient(section('Pasiyent'))
    const user = userEvent.setup()
    const birthDate = within(section('Pasiyent')).getByRole('textbox', { name: 'Doğum tarixi' })
    await user.type(birthDate, '31.02.2024')
    await user.click(screen.getByRole('button', { name: 'Yadda saxla' }))
    expect(await screen.findByText('kimi daxil edin', { exact: false })).toBeInTheDocument()
    expect(asked.some(({ method }) => method === 'PUT')).toBe(false)

    await user.clear(birthDate)
    await user.type(birthDate, '01.01.2100')
    await user.tab()
    expect(screen.getByText('Doğum tarixi gələcəkdə ola bilməz')).toBeInTheDocument()

    await user.clear(birthDate)
    await user.type(birthDate, '29.02.2024')
    await user.click(screen.getByRole('button', { name: 'Yadda saxla' }))
    expect(await screen.findByText('Pasiyent yadda saxlanıldı')).toBeInTheDocument()
    expect(asked.find(({ method }) => method === 'PUT')?.body).toMatchObject({ patient: { birthDate: '2024-02-29' } })
  })

  it("shows a known phone's client with their patients; New patient registers another pet for that client", async () => {
    const asked = stubPractice({
      lookup: () => Response.json({ phone: '+994501234567', clients: [aysel] } satisfies PhoneLookupResult),
    })
    await openNewVisit()

    await searchPhone('+994 50 123 45 67')

    const found = await screen.findByRole('region', { name: 'Müştərilər' })
    expect(within(found).getByText('Məmmədova Aysel')).toBeInTheDocument()
    expect(within(found).getByText('Şəkər')).toBeInTheDocument()
    expect(within(found).getByText('Pişik')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Müştəri' })).toBeNull()

    await userEvent.setup().click(within(found).getByRole('button', { name: 'Yeni pasiyent' }))
    await fillPatient(await screen.findByRole('region', { name: 'Pasiyent' }))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Yadda saxla' }))

    expect(await screen.findByText('Pasiyent yadda saxlanıldı')).toBeInTheDocument()
    const registration = asked.find((request) => request.path === `${practicePath}/registrations`)
    expect(registration?.body).toMatchObject({ client: { type: 'existing', id: aysel.id }, patient: { name: 'Bəbir' } })
  })

  /** From a known phone to the arrival's form, with Şəkər chosen. */
  async function chooseAysel(who = me, stub: Stub = {}) {
    const asked = stubPractice(
      {
        lookup: () => Response.json({ phone: '+994501234567', clients: [aysel] } satisfies PhoneLookupResult),
        ...stub,
      },
      who,
    )
    const { router } = renderApp('/visits/new')
    await screen.findByRole('heading', { level: 1, name: 'Yeni qəbul' })
    await searchPhone('+994 50 123 45 67')
    const found = await screen.findByRole('region', { name: 'Müştərilər' })
    await userEvent.setup().click(within(found).getByRole('button', { name: 'Seç: Şəkər' }))
    return { asked, router, form: await screen.findByRole('region', { name: 'Növbə' }) }
  }
  const arrivalsOf = (asked: Asked[]) =>
    asked.filter(({ method, path }) => method === 'PUT' && path.startsWith(`${practicePath}/arrivals/`))
  const receptionist = meOf({ practice: { ...me.practice, roles: ['receptionist'] } })

  it('SC-1: an emergency goes to the Queue with whom they wait for and why, by a receptionist, who starts no visit (#81)', async () => {
    const { asked, router, form } = await chooseAysel(receptionist)
    const user = userEvent.setup()
    expect(within(form).getByRole('radio', { name: 'Randevusuz' })).toBeChecked()
    expect(within(form).getByRole('combobox', { name: 'Kimi gözləyir' })).toHaveValue('')
    expect(screen.queryByRole('button', { name: 'Qəbulu başlat' })).toBeNull()

    await user.click(within(form).getByRole('radio', { name: 'Təcili' }))
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Kimi gözləyir' }), me.id)
    await user.type(within(form).getByRole('textbox', { name: 'Müraciət səbəbi' }), 'Maşın vurub')
    await user.click(screen.getByRole('button', { name: 'Növbəyə əlavə et' }))

    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(await screen.findByText('Növbəyə əlavə edildi')).toBeInTheDocument()
    expect(arrivalsOf(asked).map(({ body }) => body)).toEqual([
      {
        client: { type: 'existing', id: aysel.id },
        patient: { type: 'existing', id: aysel.patients[0]?.id },
        kind: 'emergency',
        veterinarianId: me.id,
        reason: 'Maşın vurub',
      },
    ])
  })

  it("SC-1: a vet's Start visit says how they came and why, in one request; tried again, it keeps its id (#81)", async () => {
    let fails = true
    const { asked, router, form } = await chooseAysel(me, {
      start: () => {
        if (fails) return problemAnswer(500, 'Internal server error')
        return Response.json({ clientId: aysel.id, patientId: aysel.id, visitId: aysel.id })
      },
    })
    const user = userEvent.setup()
    // A vet who adds somebody is who they wait for, until they say otherwise.
    expect(within(form).getByRole('combobox', { name: 'Kimi gözləyir' })).toHaveValue(me.id)
    await user.type(within(form).getByRole('textbox', { name: 'Müraciət səbəbi' }), 'Yemir')
    await user.click(screen.getByRole('button', { name: 'Qəbulu başlat' }))
    expect(await screen.findByText('Dəyişiklikləri yadda saxlamaq mümkün olmadı')).toBeInTheDocument()

    fails = false
    await user.click(screen.getByRole('button', { name: 'Qəbulu başlat' }))
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/visits\/[0-9a-f]{8}-[0-9a-f]{4}-7/))
    expect(arrivalsOf(asked)).toEqual([])
    const starts = asked.filter(({ method, path }) => method === 'PUT' && path.startsWith(`${practicePath}/visits/`))
    expect(starts.map(({ path }) => path)).toEqual(Array(2).fill(`${practicePath}${router.state.location.pathname}`))
    expect(starts[1]?.body).toEqual({
      client: { type: 'existing', id: aysel.id },
      patient: { type: 'existing', id: aysel.patients[0]?.id },
      kind: 'walk_in',
      reason: 'Yemir',
    })
  })

  it('says so when the patient waits already, as after a try whose answer was lost', async () => {
    await chooseAysel(receptionist, { arrive: () => problemAnswer(409, 'The id is another arrival') })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Növbəyə əlavə et' }))
    expect(await screen.findByText('Bu pasiyent artıq növbədədir')).toBeInTheDocument()
  })

  it('another patient chosen instead is another arrival', async () => {
    const { asked, form } = await chooseAysel(receptionist, {
      arrive: () => problemAnswer(500, 'Internal server error'),
    })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Növbəyə əlavə et' }))
    await screen.findByText('Dəyişiklikləri yadda saxlamaq mümkün olmadı')
    await user.click(screen.getByRole('button', { name: 'Dəyiş' }))
    expect(form).not.toBeInTheDocument()
    await searchPhone('+994 50 123 45 67')
    await user.click(await screen.findByRole('button', { name: 'Seç: Şəkər' }))
    await user.click(screen.getByRole('button', { name: 'Növbəyə əlavə et' }))
    await waitFor(() => expect(arrivalsOf(asked)).toHaveLength(2))
    expect(new Set(arrivalsOf(asked).map(({ path }) => path)).size).toBe(2)
  })

  it('warns, without blocking, when a new client is entered on a number another client has (story 26)', async () => {
    const asked = stubPractice({
      lookup: () => Response.json({ phone: '+994501234567', clients: [aysel] } satisfies PhoneLookupResult),
    })
    await openNewVisit()
    await searchPhone('0501234567')

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Yeni müştəri' }))

    expect(await screen.findByText('Bu telefon nömrəsi başqa müştəridə qeyd olunub')).toBeInTheDocument()
    await fillClient(section('Müştəri'))
    await fillPatient(section('Pasiyent'))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Yadda saxla' }))

    expect(await screen.findByText('Pasiyent yadda saxlanıldı')).toBeInTheDocument()
    const registration = asked.find((request) => request.path === `${practicePath}/registrations`)
    expect(registration?.body).toMatchObject({ client: { type: 'new', phone: '0501234567', lastName: 'Əliyev' } })
  })

  it('refuses blank required fields and a phone that is not one, and sends nothing', async () => {
    const asked = stubPractice()
    await openNewVisit()

    await searchPhone('12')
    expect(await screen.findByText('Nömrəni +994 50 123 45 67 kimi daxil edin')).toBeInTheDocument()
    expect(asked.some((request) => request.path.endsWith('/clients/lookup'))).toBe(false)

    await userEvent.setup().clear(screen.getByRole('textbox', { name: 'Telefon' }))
    await searchPhone('050 123 45 67')
    await screen.findByRole('region', { name: 'Müştəri' })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Yadda saxla' }))

    expect(await screen.findByText('İşarələnmiş sahələri yoxlayın')).toBeInTheDocument()
    const client = section('Müştəri')
    const patient = section('Pasiyent')
    expect(within(client).getAllByText('Bu sahəni doldurun')).toHaveLength(2)
    expect(within(patient).getByText('Pasiyentin adını daxil edin')).toBeInTheDocument()
    expect(within(patient).getAllByText('Bu sahəni doldurun')).toHaveLength(2)
    expect(asked.some((request) => request.path.endsWith('/registrations'))).toBe(false)
  })

  it('adds a breed inline in the language of the screen and saves the patient with it', async () => {
    const asked = stubPractice({
      breed: (body) => {
        const { speciesId, name } = body as { speciesId: string; name: string }
        return Response.json(
          { id: '019a3f00-0000-7000-8000-0000000000b9', speciesId, name: { az: name, ru: null, en: null } },
          {
            status: 201,
          },
        )
      },
    })
    await openNewVisit()
    await searchPhone('050 123 45 67')
    await fillClient(await screen.findByRole('region', { name: 'Müştəri' }))
    await fillPatient(section('Pasiyent'))
    const user = userEvent.setup()

    await user.click(within(section('Pasiyent')).getByRole('button', { name: 'Cins əlavə et' }))
    await user.type(within(section('Pasiyent')).getByRole('textbox', { name: 'Cins' }), 'Qafqaz çoban iti')
    await user.click(within(section('Pasiyent')).getByRole('button', { name: 'Əlavə et' }))

    await waitFor(() => expect(asked.some((request) => request.path.includes('/breeds/'))).toBe(true))
    const added = asked.find((request) => request.path.includes('/breeds/'))
    expect(added?.body).toEqual({ speciesId: dog, language: 'az', name: 'Qafqaz çoban iti' })
    await user.click(screen.getByRole('button', { name: 'Yadda saxla' }))
    expect(await screen.findByText('Pasiyent yadda saxlanıldı')).toBeInTheDocument()
    const registration = asked.find((request) => request.path === `${practicePath}/registrations`)
    expect(registration?.body).toMatchObject({ patient: { breedId: '019a3f00-0000-7000-8000-0000000000b9' } })
  })

  it("marks the microchip when it is another patient's, and keeps what was typed", async () => {
    stubPractice({
      register: () =>
        Response.json(
          {
            type: 'about:blank',
            title: "The microchip is another patient's",
            status: 409,
            errors: [{ path: ['patient', 'microchipNumber'], code: 'taken', message: 'Recorded for another patient' }],
          },
          { status: 409, headers: { 'content-type': 'application/problem+json' } },
        ),
    })
    const { router } = renderApp('/visits/new')
    await screen.findByRole('heading', { level: 1, name: 'Yeni qəbul' })
    await searchPhone('050 123 45 67')
    await fillClient(await screen.findByRole('region', { name: 'Müştəri' }))
    await fillPatient(section('Pasiyent'))

    await userEvent.setup().click(screen.getByRole('button', { name: 'Yadda saxla' }))

    expect(await screen.findByText('Bu mikroçip başqa pasiyentdə qeyd olunub')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/visits/new')
    expect(within(section('Müştəri')).getByRole('textbox', { name: 'Soyad' })).toHaveValue('Əliyev')
  })

  it('says the changes were not saved when the API fails, and keeps what was typed', async () => {
    stubPractice({ register: () => problemAnswer(500, 'Internal server error') })
    await openNewVisit()
    await searchPhone('050 123 45 67')
    await fillClient(await screen.findByRole('region', { name: 'Müştəri' }))
    await fillPatient(section('Pasiyent'))

    await userEvent.setup().click(screen.getByRole('button', { name: 'Yadda saxla' }))

    expect(await screen.findByText('Dəyişiklikləri yadda saxlamaq mümkün olmadı')).toBeInTheDocument()
    expect(within(section('Pasiyent')).getByRole('textbox', { name: 'Ad' })).toHaveValue('Bəbir')
  })

  it.each(languages)('speaks %s on every field of an unknown phone, with no axe violations', async (language) => {
    stubPractice({}, meOf({ language }))
    setLanguage(language)
    const expected = words[language]
    await openNewVisit(language)

    await searchPhone('050 123 45 67', language)

    const client = await screen.findByRole('region', { name: expected.client })
    for (const label of [expected.firstName, expected.lastName, expected.patronymic]) {
      expect(within(client).getByRole('textbox', { name: label })).toBeInTheDocument()
    }
    expect(within(client).getByRole('combobox', { name: expected.preferredLanguage })).toHaveValue(language)
    const patient = section(expected.patient)
    expect(within(patient).getByRole('textbox', { name: expected.patientName })).toBeInTheDocument()
    expect(within(patient).getByRole('combobox', { name: expected.species })).toBeInTheDocument()
    expect(within(patient).getByRole('combobox', { name: expected.breed })).toBeInTheDocument()
    expect(within(patient).getByRole('group', { name: expected.sex })).toBeInTheDocument()
    expect(within(patient).getByRole('group', { name: expected.neutered })).toBeInTheDocument()
    expect(within(patient).getByRole('textbox', { name: expected.colour })).toBeInTheDocument()
    expect(within(patient).getByRole('textbox', { name: expected.microchip })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: expected.save })).toBeInTheDocument()
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

    // Blank required fields are refused in the same language, and the page stays accessible with its errors showing.
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: expected.save }))
    expect(await screen.findByText(expected.formCheck)).toBeInTheDocument()
    expect(within(client).getAllByText(expected.required)).toHaveLength(2)
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])

    // Filled in, Save registers and confirms in the same language.
    await user.type(within(client).getByRole('textbox', { name: expected.firstName }), 'Rəşad')
    await user.type(within(client).getByRole('textbox', { name: expected.lastName }), 'Əliyev')
    await user.type(within(patient).getByRole('textbox', { name: expected.patientName }), 'Bəbir')
    await user.selectOptions(within(patient).getByRole('combobox', { name: expected.species }), dog)
    await user.click(within(patient).getByRole('radio', { name: expected.male }))
    await user.click(screen.getByRole('button', { name: expected.save }))
    expect(await screen.findByText(expected.saved)).toBeInTheDocument()
    // Then the arrival's own form.
    const arrival = await screen.findByRole('region', { name: expected.queue })
    expect(within(arrival).getByRole('radio', { name: expected.emergency })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: expected.add })).toBeInTheDocument()
    expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
  })

  it.each(languages)(
    "shows a known phone's client with their patients in %s, with no axe violations",
    async (language) => {
      stubPractice(
        { lookup: () => Response.json({ phone: '+994501234567', clients: [aysel] } satisfies PhoneLookupResult) },
        meOf({ language }),
      )
      setLanguage(language)
      const expected = words[language]
      await openNewVisit(language)

      await searchPhone('050 123 45 67', language)

      const found = await screen.findByRole('region', { name: expected.clients })
      expect(within(found).getByText('Məmmədova Aysel')).toBeInTheDocument()
      expect(within(found).getByText('Şəkər')).toBeInTheDocument()
      expect(within(found).getByText(expected.cat)).toBeInTheDocument()
      expect(within(found).getByRole('button', { name: expected.newPatient })).toBeInTheDocument()
      expect(within(found).getByRole('button', { name: expected.newClient })).toBeInTheDocument()
      expect(violationsOf(await axe(document.body, axeOptions))).toEqual([])
    },
  )
})
