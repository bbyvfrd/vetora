import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'

/**
 * `pnpm local:demo`: a clinic with a working day in it, to look round the app and try it (`pnpm dev` has to be running).
 * The operator's commands bring the database up to date and make the clinic, its staff, its price list and its stock; the rest goes through the API as its
 * receptionist and its vets, so every rule holds for it as for a real one. Everybody in it is made up, and it goes into
 * this checkout's own database only. The clinic is `demo`, or
 * the code given (`pnpm local:demo demo2`); one that is there already stays as it is.
 */

const SLUG = process.argv[2] ?? 'demo'
const PASSWORD = 'local-demo-only-1'
const STAFF = [
  { handle: 'dr.leyla', name: 'Leyla Həsənova', roles: 'veterinarian' },
  { handle: 'dr.kamran', name: 'Kamran Əliyev', roles: 'veterinarian' },
  { handle: 'desk', name: 'Nigar Quliyeva', roles: 'receptionist' },
]

const root = join(import.meta.dirname, '..')
const ports = parseEnv(readFileSync(join(root, '.env'), 'utf8'))
const api = `http://localhost:${ports.VETORA_API_PORT ?? 3000}`
const web = `http://localhost:${ports.VETORA_WEB_PORT ?? 5173}`

/** An id as the API takes them: version 7, which begins with the time. */
function newId(): string {
  const time = Date.now().toString(16).padStart(12, '0')
  return `${time.slice(0, 8)}-${time.slice(8)}-7${randomUUID().slice(15)}`
}

function stop(why: string): never {
  console.error(why)
  process.exit(1)
}

/** One of the operator's commands (apps/api/docs/commands.md); the password goes to the prompt's standard input. */
function command(name: string, args: string[], input = ''): void {
  const run = spawnSync('pnpm', ['--silent', '--filter', '@vetora/api', name, '--', ...args], {
    cwd: root,
    input,
    encoding: 'utf8',
  })
  if (run.status !== 0) stop(`${name} failed:\n${run.stdout}${run.stderr}`)
}

function commandOnFile(name: string, content: unknown, ...args: string[]): void {
  const folder = mkdtempSync(join(tmpdir(), 'vetora-demo-'))
  try {
    const file = join(folder, `${name}.json`)
    writeFileSync(file, JSON.stringify(content))
    command(name, ['--practice', SLUG, '--file', file, ...args])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

// biome-ignore lint/suspicious/noExplicitAny: a script that reads a field here and there; the API checks what it is sent
type Json = any

/** The app as one of the staff sees it: `call('PUT', '/visits/…', body)` answers the JSON, or ends the script. */
async function signIn(handle: string) {
  const headers = { 'content-type': 'application/json', origin: web }
  const answer = await fetch(`${api}/api/auth/sign-in/username`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ username: `${handle}@${SLUG}`, password: PASSWORD }),
  })
  if (!answer.ok) stop(`${handle} could not sign in: ${answer.status} ${await answer.text()}`)
  const cookie = answer.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ')
  const me: Json = await (await fetch(`${api}/api/me`, { headers: { cookie } })).json()
  const call = async (method: string, path: string, body?: unknown, version?: number): Promise<Json> => {
    const response = await fetch(`${api}/api/p/${me.practice.id}${path}`, {
      method,
      headers: {
        ...headers,
        cookie,
        'vetora-location': me.locations[0].id,
        ...(version === undefined ? {} : { 'if-match': `"${version}"` }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    if (!response.ok) stop(`${method} ${path} as ${handle}: ${response.status} ${text}`)
    return text ? JSON.parse(text) : undefined
  }
  return { id: me.id as string, call }
}

/** A day so many days from today, in the clinic's time zone. */
const day = (from: number) =>
  new Date(Date.now() + from * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Baku' })

const words = (az: string, ru: string, en: string) => ({ az, ru, en })
const service = (names: object, category: string, priceMinor: number) => ({
  names,
  category,
  priceMinor,
  currency: 'AZN',
})
const product = (names: object, more: object) => ({
  names,
  isControlled: false,
  requiresPrescription: false,
  currency: 'AZN',
  ...more,
})
const lot = (name: string, lotNumber: string, expiresIn: number, quantity: number, costTotalMinor: number) => ({
  product: name,
  lotNumber,
  expiryOn: day(expiresIn),
  quantity,
  costTotalMinor,
  currency: 'AZN',
})

await fetch(`${api}/api/health`).catch(() => stop(`The app does not answer on ${api}. Start it first: pnpm dev`))
command('migrate', [])
const there = execFileSync(
  'docker',
  [
    'compose',
    'exec',
    '-T',
    'postgres',
    'psql',
    '-U',
    'postgres',
    '-d',
    'vetora',
    '-Atc',
    'select slug from control.practice',
  ],
  { cwd: root, encoding: 'utf8' },
)
if (there.split('\n').includes(SLUG)) {
  console.log(`The clinic ${SLUG} is there already: ${web}, password ${PASSWORD}. For a new one give another code.`)
  process.exit(0)
}

console.log('Making the clinic, its staff, prices and stock …')
command(
  'provision-practice',
  [
    ...['--slug', SLUG, '--name', 'Demo Vet', '--location-name', 'Nərimanov'],
    ...['--manager-handle', 'manager', '--manager-name', 'Rəna Məmmədova'],
  ],
  `${PASSWORD}\n`,
)
for (const { handle, name, roles } of STAFF) {
  command('add-staff', ['--practice', SLUG, '--handle', handle, '--name', name, '--roles', roles], `${PASSWORD}\n`)
}
commandOnFile('load-services', [
  service(words('Müayinə', 'Осмотр', 'Consultation'), 'consultation', 2500),
  service(words('Təkrar müayinə', 'Повторный осмотр', 'Recheck'), 'consultation', 1500),
  service(words('Peyvəndləmə', 'Вакцинация', 'Vaccination'), 'procedure', 2000),
  service(words('Qan analizi', 'Анализ крови', 'Blood test'), 'lab', 3500),
  service(words('Ultrasəs müayinəsi', 'УЗИ', 'Ultrasound'), 'procedure', 4000),
  service(words('Dırnaq kəsilməsi', 'Стрижка когтей', 'Nail trim'), 'grooming', 800),
])
const dose = (species: string, defaultPerKg: number, maxPerKg: number) => ({
  species,
  defaultPerKg,
  maxPerKg,
  unit: 'mg',
})
commandOnFile('load-products', [
  product(words('Amoksisillin', 'Амоксициллин', 'Amoxicillin'), {
    kind: 'drug',
    stockUnit: 'tablet',
    strength: '250 mg',
    concentration: { amount: 250, unit: 'mg' },
    requiresPrescription: true,
    priceMinor: 60,
    minStock: 50,
    doses: [dose('dog', 12.5, 20), dose('cat', 12.5, 20)],
  }),
  product(words('Meloksikam', 'Мелоксикам', 'Meloxicam'), {
    kind: 'drug',
    stockUnit: 'ml',
    packSize: 10,
    strength: '0.5 mg/ml',
    concentration: { amount: 0.5, unit: 'mg' },
    requiresPrescription: true,
    priceMinor: 120,
    minStock: 20,
    doses: [dose('dog', 0.1, 0.2), dose('cat', 0.05, 0.1)],
  }),
  product(words('Ketamin', 'Кетамин', 'Ketamine'), {
    kind: 'drug',
    stockUnit: 'ampoule',
    strength: '50 mg/ml, 2 ml',
    isControlled: true,
    requiresPrescription: true,
    priceMinor: 800,
  }),
  product(words('Quduzluq peyvəndi', 'Вакцина от бешенства', 'Rabies vaccine'), {
    kind: 'drug',
    stockUnit: 'ampoule',
    strength: '1 ml',
    requiresPrescription: true,
    priceMinor: 1500,
    minStock: 5,
  }),
  product(words('Tənzif', 'Марля', 'Gauze'), { kind: 'consumable', stockUnit: 'piece', priceMinor: 30 }),
  product(words('Quru pişik yemi, 2 kq', 'Сухой корм для кошек, 2 кг', 'Dry cat food, 2 kg'), {
    kind: 'retail',
    stockUnit: 'piece',
    priceMinor: 2400,
  }),
  product(words('Birə boyunluğu', 'Ошейник от блох', 'Flea collar'), {
    kind: 'retail',
    stockUnit: 'piece',
    priceMinor: 1200,
    minStock: 10,
  }),
])
commandOnFile(
  'receive-stock',
  {
    documentNumber: 'DEMO-1',
    supplier: 'Demo Vet Supply',
    lines: [
      lot('Amoxicillin', 'AMX-2207', 400, 120, 3000),
      lot('Amoxicillin', 'AMX-1101', 20, 12, 300),
      lot('Meloxicam', 'MLX-07', 300, 40, 2400),
      lot('Ketamine', 'KET-15', 500, 10, 4000),
      lot('Rabies vaccine', 'RAB-31', 250, 12, 9000),
      lot('Gauze', 'GZ-1', 900, 200, 2000),
      lot('Dry cat food, 2 kg', 'CF-2', 200, 15, 22_500),
      lot('Flea collar', 'FC-9', 700, 6, 3600),
    ],
  },
  '--received-by',
  'dr.leyla',
)

console.log('Making its clients, patients and a day of work …')
const leyla = await signIn('dr.leyla')
const kamran = await signIn('dr.kamran')
const desk = await signIn('desk')

const { species } = await desk.call('GET', '/species')
const { services } = await desk.call('GET', '/services')
const { products } = await leyla.call('GET', '/products')
const { protocols } = await leyla.call('GET', '/preventive/protocols')
const setup = await desk.call('GET', '/schedule/setup')
const idOf = (list: Json[], name: string): string =>
  list.find((entry) => (entry.names ?? entry.name).en === name)?.id ?? stop(`nothing is called ${name}`)

/** A client with one patient. The numbers are of a range that is given to nobody. */
let phones = 0
async function register(
  firstName: string,
  lastName: string,
  animal: { name: string; species: string; sex: string; born: number; colour?: string },
  language = 'az',
) {
  phones += 1
  const patient = {
    type: 'new',
    id: newId(),
    name: animal.name,
    speciesId: species.find(({ code }: Json) => code === animal.species).id,
    sex: animal.sex,
    birthDate: day(-animal.born),
    colour: animal.colour ?? null,
  }
  const client = {
    type: 'new',
    id: newId(),
    firstName,
    lastName,
    phone: `+99450000${String(phones).padStart(4, '0')}`,
    preferredLanguage: language,
  }
  await desk.call('PUT', '/registrations', { client, patient })
  return { client: { type: 'existing', id: client.id }, patient: { type: 'existing', id: patient.id } }
}
type Registered = Awaited<ReturnType<typeof register>>

const rex = await register('Aysel', 'Məmmədova', {
  name: 'Reks',
  species: 'dog',
  sex: 'male',
  born: 1600,
  colour: 'qara',
})
const mia = await register('Tural', 'Həsənli', {
  name: 'Miya',
  species: 'cat',
  sex: 'female',
  born: 900,
  colour: 'boz',
})
const bella = await register('Олег', 'Иванов', { name: 'Белла', species: 'dog', sex: 'female', born: 2900 }, 'ru')
const simba = await register('Günel', 'Rzayeva', {
  name: 'Simba',
  species: 'cat',
  sex: 'male',
  born: 400,
  colour: 'kürən',
})
const boss = await register('Elçin', 'Quliyev', { name: 'Boss', species: 'dog', sex: 'male', born: 2100 })
const luna = await register('Sevda', 'İsmayılova', { name: 'Luna', species: 'cat', sex: 'female', born: 150 })
const zara = await register('Murad', 'Abbasov', {
  name: 'Zara',
  species: 'dog',
  sex: 'female',
  born: 700,
  colour: 'ağ',
})
const coco = await register('James', 'Carter', { name: 'Coco', species: 'bird', sex: 'unknown', born: 800 }, 'en')

type Vet = Awaited<ReturnType<typeof signIn>>
type Note = { reasonForVisit: string } & Partial<
  Record<'anamnesis' | 'examination' | 'diagnosis' | 'treatment' | 'recommendations', string>
>
const emptyNote = { anamnesis: '', examination: '', diagnosis: '', treatment: '', recommendations: '' }

/** A visit begun, with its note and what was measured; it stays open. */
async function visit(vet: Vet, who: Registered, note: Note, measured: { weight: number; temperature?: number }) {
  const visitId = newId()
  await vet.call('PUT', `/visits/${visitId}`, { ...who, kind: 'walk_in', reason: note.reasonForVisit })
  const observe = (kind: string, value: number, unit: string) =>
    vet.call('PUT', `/visits/${visitId}/observations/${newId()}`, { kind, value, unit })
  await observe('weight', measured.weight, 'kg')
  if (measured.temperature) await observe('temperature', measured.temperature, '°C')
  const { version } = await vet.call('GET', `/visits/${visitId}`)
  await vet.call('PUT', `/visits/${visitId}/note`, { ...emptyNote, ...note }, version)
  return visitId
}
async function complete(vet: Vet, visitId: string) {
  const { version } = await vet.call('GET', `/visits/${visitId}`)
  await vet.call('POST', `/visits/${visitId}/complete`, undefined, version)
}

/** The invoice of a visit, issued; what a visit dispensed or gave is on it already. `paid` is what was paid of it. */
async function invoice(who: Registered, visitId: string, names: string[], paid?: { part: number; method: string }) {
  let drafted: Json = (await desk.call('GET', `/visits/${visitId}/invoice`)).invoice
  for (const name of names) {
    const line = { serviceId: idOf(services, name), quantity: 1 }
    drafted = drafted
      ? await desk.call('PUT', `/invoices/${drafted.id}/lines/${newId()}`, line, drafted.version)
      : await desk.call('PUT', `/invoices/${newId()}`, {
          ...{ visitId, patientId: who.patient.id, clientId: who.client.id },
          line: { ...line, id: newId() },
        })
  }
  const issued = await desk.call('POST', `/invoices/${drafted.id}/issue`, undefined, drafted.version)
  if (paid) await pay(issued, paid)
}
async function pay(issued: Json, { part, method }: { part: number; method: string }) {
  await desk.call(
    'PUT',
    `/invoices/${issued.id}/payments/${newId()}`,
    {
      amountMinor: Math.round(issued.totalMinor * part),
      method,
      receivedMinor: null,
      owedMinor: issued.totalMinor,
      fiscalReceiptNumber: null,
    },
    issued.version,
  )
}
const cash = { part: 1, method: 'cash' }
const card = { part: 1, method: 'card' }

/** The batch of a product that expires first. */
const lotOf = async (vet: Vet, productId: string): Promise<string> =>
  (await vet.call('GET', `/products/${productId}/lots`)).lots[0].id
const protocolFor = (name: string, code: string): string => {
  const speciesId = species.find((one: Json) => one.code === code).id
  return protocols.find((one: Json) => one.name.en === name && one.speciesId === speciesId).id
}

// An ear infection: a prescription, dispensed, and paid in cash.
const ear = await visit(
  leyla,
  rex,
  {
    reasonForVisit: 'Qulağını qaşıyır, başını silkələyir',
    anamnesis: 'Üç gündür davam edir. İştahası yaxşıdır.',
    examination: 'Sol qulaq keçidi qızarıb, tünd ifrazat var.',
    diagnosis: 'Xarici otit, sol tərəfli',
    treatment: 'Qulaq təmizləndi, antibiotik təyin edildi.',
    recommendations: 'On gündən sonra təkrar müayinə.',
  },
  { weight: 24.5, temperature: 38.7 },
)
await leyla.call('PUT', `/patients/${rex.patient.id}/alerts/${newId()}`, {
  kind: 'allergy',
  text: 'toyuq zülalı',
})
const amoxicillin = idOf(products, 'Amoxicillin')
const prescriptionId = newId()
const lineId = newId()
const drafted = await leyla.call('PUT', `/prescriptions/${prescriptionId}`, {
  visitId: ear,
  line: {
    ...{ id: lineId, productId: amoxicillin, dose: 1, route: 'oral', frequency: 'twice_a_day', days: 7, quantity: 14 },
    ...{ note: 'Yeməklə birlikdə', suppliedByClinic: true },
  },
})
await leyla.call('POST', `/prescriptions/${prescriptionId}/issue`, undefined, drafted.version)
const lots = (await leyla.call('GET', `/products/${amoxicillin}/lots`)).lots
const batch = lots.find(({ onHand }: Json) => onHand >= 14).id
await leyla.call('PUT', `/prescriptions/${prescriptionId}/lines/${lineId}/dispenses/${newId()}`, {
  lotId: batch,
  quantity: 14,
})
await complete(leyla, ear)
await leyla.call('PUT', `/visits/${ear}/recheck`, { recheck: { dueOn: day(10), reason: 'Qulağa baxmaq' } })
await invoice(rex, ear, ['Consultation'], cash)

// A vaccination, with the next one on the due list; paid by card.
const jab = await visit(
  kamran,
  mia,
  { reasonForVisit: 'İllik peyvənd', examination: 'Sağlamdır.', treatment: 'Quduzluq peyvəndi vuruldu.' },
  { weight: 4.2, temperature: 38.5 },
)
const rabies = idOf(products, 'Rabies vaccine')
await kamran.call('PUT', `/visits/${jab}/administrations/${newId()}`, {
  productId: rabies,
  lotId: await lotOf(kamran, rabies),
  given: { dose: 1, route: 'subcutaneous' },
  quantity: 1,
  schedule: { protocolId: protocolFor('Rabies', 'cat'), nextDueOn: day(365) },
})
await complete(kamran, jab)
await invoice(mia, jab, ['Vaccination'], card)

// An ultrasound, half of it paid: a debt. Ketamine puts a line in the controlled drug register.
const scan = await visit(
  leyla,
  bella,
  {
    reasonForVisit: 'Рвота второй день',
    anamnesis: 'Съела кость. Пьёт мало.',
    examination: 'Живот напряжён, болезненный.',
    diagnosis: 'Подозрение на инородное тело',
    treatment: 'УЗИ под седацией. Инородного тела нет, гастрит.',
    recommendations: 'Диета пять дней.',
  },
  { weight: 31, temperature: 39.2 },
)
const ketamine = idOf(products, 'Ketamine')
await leyla.call('PUT', `/visits/${scan}/administrations/${newId()}`, {
  productId: ketamine,
  lotId: await lotOf(leyla, ketamine),
  given: { dose: 1.5, route: 'intramuscular' },
  quantity: 1,
})
await leyla.call('PUT', `/patients/${bella.patient.id}/problems/${newId()}`, {
  title: 'Хронический гастрит',
  note: '',
  visitId: scan,
})
await complete(leyla, scan)
await invoice(bella, scan, ['Consultation', 'Ultrasound', 'Blood test'], { part: 0.5, method: 'card' })

// Nails, not paid yet.
const nails = await visit(kamran, simba, { reasonForVisit: 'Dırnaq kəsilməsi' }, { weight: 5.1 })
await complete(kamran, nails)
await invoice(simba, nails, ['Nail trim'])

// One in the room now, two who wait, the first of them an emergency.
await visit(
  leyla,
  zara,
  { reasonForVisit: 'Sağ arxa ayağını çəkir', anamnesis: 'Dünən qaçarkən yıxılıb.' },
  { weight: 18.3 },
)
for (const [who, kind, reason] of [
  [luna, 'walk_in', 'Yemir, halsızdır'],
  [boss, 'emergency', 'Maşın vurub'],
] as const) {
  await desk.call('PUT', `/arrivals/${newId()}`, { ...who, kind, veterinarianId: kamran.id, reason })
}

// The schedule of today and of the days to come.
const book = (who: Registered, vet: Vet, type: string, on: number, time: string, reason: string) =>
  desk.call('PUT', `/appointments/${newId()}`, {
    ...{ typeId: idOf(setup.types, type), veterinarianId: vet.id, day: day(on), time, roomId: null, reason, notes: '' },
    ...{ clientId: who.client.id, patientId: who.patient.id },
  })
await book(mia, leyla, 'Follow-up visit', 0, '09:00', 'Tikişlərə baxmaq')
await book(coco, kamran, 'Consultation', 0, '18:00', 'Lələk tökülməsi')
await book(simba, leyla, 'Vaccination', 1, '10:30', 'Kompleks peyvənd')
await book(bella, leyla, 'Follow-up visit', 2, '12:00', 'Контроль после УЗИ')
await book(luna, kamran, 'Vaccination', 2, '15:00', 'İlk peyvənd')
await book(boss, leyla, 'Surgery', 3, '11:00', 'Kastrasiya')
await book(rex, leyla, 'Follow-up visit', 10, '11:00', 'Qulağa baxmaq')

// What is due: given elsewhere, some of it long ago.
for (const [who, code, protocol, given, next] of [
  [rex, 'dog', 'Rabies', -372, -7],
  [boss, 'dog', 'Deworming', -88, 2],
  [zara, 'dog', 'Rabies', -350, 15],
] as const) {
  await leyla.call('PUT', `/patients/${who.patient.id}/preventive/${newId()}`, {
    ...{ protocolId: protocolFor(protocol, code), givenOn: day(given), nextDueOn: day(next) },
    ...{ product: '', batchNumber: '' },
  })
}

// Over the counter: food and a collar.
const sale = await desk.call('PUT', `/invoices/${newId()}`, {
  ...{ visitId: null, clientId: null },
  line: { id: newId(), productId: idOf(products, 'Dry cat food, 2 kg'), quantity: 1 },
})
const sold = await desk.call(
  'PUT',
  `/invoices/${sale.id}/lines/${newId()}`,
  { productId: idOf(products, 'Flea collar'), quantity: 1 },
  sale.version,
)
// Its payment issues it: nobody is named to owe it.
await pay(sold, cash)

console.log(`
The demo clinic is ready: ${web}
  Clinic ${SLUG}, password ${PASSWORD} for everyone
  desk        Nigar, the receptionist
  dr.leyla    a vet
  dr.kamran   a vet
  manager     Rəna, the manager: the dashboard and the settings; asks for an authenticator app at the first sign in`)
