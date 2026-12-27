import { createHash } from 'node:crypto'
import {
  type Appointment,
  DOCUMENT_TEMPLATE_VERSION,
  type DocumentList,
  type DocumentPreview,
  type DocumentRequest,
  type FileLink,
  type Invoice,
  type IssuedDocument,
  type PatientPreventive,
  type Prescription,
  type Products,
  type ScheduleSetup,
  type Visit,
} from '@vetora/contracts'
import { pino } from 'pino'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadProducts } from '../modules/inventory/index.js'
import { migrate } from '../platform/db/migrator.js'
import {
  connectTestClient,
  databaseTestsEnabled,
  escapeIdentifier as ident,
  resetTestDatabase,
  type TestClient,
  type TestDatabaseUrls,
  testDatabaseUrls,
} from '../platform/db/test-support.js'
import { uuidv7 } from '../platform/ids.js'
import { log } from '../platform/log.js'
import {
  type ApiPractice,
  dateInBaku,
  type Login,
  provisionApiPractice,
  receiveLot,
  startRenderer,
  startStorage,
  startVisit,
} from '../test-support.js'

/**
 * What the clinic prints for a client, through the API (#96, #97, #98; spec #95, ADR 0018), seam 2, the renderer and the
 * storage fakes: what each document says, read from the record; a document issued, once for the same contents; what
 * keeps one from being issued; the lists; and the link.
 */
describe.skipIf(!databaseTestsEnabled())('the documents a clinic prints (#96, #97, #98, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  let storage: Awaited<ReturnType<typeof startStorage>>
  let renderer: Awaited<ReturnType<typeof startRenderer>>
  let vet: Login
  let desk: Login
  let groomer: Login
  let assistant: Login
  let dog: string
  let lot: { id: string; number: string }
  const products = { amoxicillin: '', rabies: '' }

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'documents.test')
    await migrator.query("select set_config('app.migration', 'documents.test', false)")
    storage = await startStorage()
    renderer = await startRenderer()
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    vet = await practice.addStaff('leyla', ['veterinarian'], { name: 'Leyla Həsənova' })
    desk = await practice.addStaff('aysel', ['receptionist'], { name: 'Aysel Quliyeva' })
    groomer = await practice.addStaff('nigar', ['groomer'])
    assistant = await practice.addStaff('kamran', ['assistant'], { name: 'Kamran Əliyev' })
    await migrator.query(
      `update ${schema()}.practice_settings set address = 'Bakı, Nizami 1', phone = '+994 12 555 00 00', tax_id = '1234567891'`,
    )
    const common = { kind: 'drug', isControlled: false, currency: 'AZN' } as const
    await loadProducts({
      migratorUrl: urls.migrator,
      practiceCode: practice.slug,
      products: [
        {
          ...common,
          names: { az: 'Amoksisillin', ru: 'Амоксициллин', en: 'Amoxicillin' },
          stockUnit: 'tablet',
          doses: [],
          strength: '250 mg',
          requiresPrescription: true,
          priceMinor: 50,
        },
        {
          ...common,
          names: { en: 'Nobivac Rabies' },
          stockUnit: 'ampoule',
          doses: [],
          requiresPrescription: false,
          priceMinor: 1500,
        },
      ],
    })
    const listed = (await read<Products>('/products')).products
    products.amoxicillin = listed.find(({ names }) => names.en === 'Amoxicillin')?.id as string
    products.rabies = listed.find(({ names }) => names.en === 'Nobivac Rabies')?.id as string
    lot = await receiveLot(urls, practice, { product: 'Nobivac Rabies' })
    const { species } = await read<{ species: { id: string; code: string }[] }>('/species')
    dog = species.find(({ code }) => code === 'dog')?.id as string
  }, 60_000)
  beforeEach(() => {
    storage.down = false
    renderer.answer = 200
    renderer.asked.length = 0
  })
  afterAll(async () => {
    await renderer?.close()
    await storage?.close()
    await practice?.drop()
    await migrator?.end()
  })

  const schema = () => ident(practice.schema)
  const answered = async <T>(response: Response): Promise<T> => {
    expect(response.status).toBe(200)
    return (await response.json()) as T
  }
  const read = async <T>(path: string, login = vet) => answered<T>(await practice.request(login, path))
  const put = <T>(path: string, body: unknown, login = vet, version?: number) =>
    practice
      .request(login, path, {
        method: 'PUT',
        body,
        headers: version === undefined ? {} : { 'if-match': `"${version}"` },
      })
      .then((response) => answered<T>(response))
  const post = <T>(path: string, version: number, login = vet, body?: unknown) =>
    practice
      .request(login, path, { method: 'POST', body, headers: { 'if-match': `"${version}"` } })
      .then((response) => answered<T>(response))

  const contents = (document: DocumentRequest, login = desk) =>
    practice.request(login, '/documents/contents', { method: 'POST', body: document })
  const says = async (document: DocumentRequest, login = desk) =>
    answered<DocumentPreview>(await contents(document, login))
  const issue = (document: DocumentRequest, { language = 'az', login = desk } = {}) =>
    practice.request(login, '/documents', { method: 'POST', body: { document, language } })
  const issued = async (document: DocumentRequest, options?: { language?: string; login?: Login }) =>
    answered<IssuedDocument>(await issue(document, options))
  const listOf = async (query: string, login = desk) =>
    (await read<DocumentList>(`/documents?${query}`, login)).documents

  const visited = () => startVisit(practice, vet, dog)
  const clinic = {
    name: 'Alfa Vet',
    address: 'Bakı, Nizami 1',
    phone: '+994 12 555 00 00',
    taxId: '1234567891',
    logoHash: null,
  }
  const shakar = {
    name: 'Şəkər',
    species: expect.objectContaining({ en: 'Dog' }),
    breed: null,
    sex: 'female',
    isNeutered: true,
    birthDate: null,
    birthDateIsEstimate: false,
    colour: null,
    microchipNumber: null,
  }
  const aysel = {
    firstName: 'Aysel',
    lastName: 'Məmmədova',
    patronymic: null,
    phone: expect.stringContaining('+994 50'),
    address: null,
  }

  const line = { dose: 1, route: 'oral', frequency: 'twice_a_day', days: 7, quantity: 14, note: 'yeməklə' }
  /** A draft prescription of the visit, one line on it. */
  const drafted = (visitId: string) =>
    put<Prescription>(`/prescriptions/${uuidv7()}`, {
      visitId,
      line: { id: uuidv7(), productId: products.amoxicillin, ...line, suppliedByClinic: true },
    })
  /** An issued prescription of a visit of its own. */
  async function prescribed() {
    const visit = await visited()
    const draft = await drafted(visit.id)
    const prescription = await post<Prescription>(`/prescriptions/${draft.id}/issue`, draft.version)
    return { visit, prescription, asked: { kind: 'prescription', prescriptionId: prescription.id } as const }
  }

  it('reads a prescription as it stands: the clinic, the vet who wrote it, the client, the animal with its weight, and each medicine', async () => {
    const visit = await visited()
    await put(`/visits/${visit.id}/observations/${uuidv7()}`, { kind: 'weight', value: 8.4, unit: 'kg' })
    const draft = await drafted(visit.id)
    const asked = { kind: 'prescription', prescriptionId: draft.id } as const
    const medicine = {
      id: draft.lines[0]?.id,
      names: { az: 'Amoksisillin', ru: 'Амоксициллин', en: 'Amoxicillin' },
      strength: '250 mg',
      isControlled: false,
      unit: 'tablet',
      ...line,
      suppliedByClinic: true,
    }
    expect(await says(asked)).toEqual({
      language: 'az',
      logo: null,
      contents: {
        kind: 'prescription',
        clinic,
        isDraft: true,
        issuedOn: null,
        veterinarian: 'Leyla Həsənova',
        client: aysel,
        patient: shakar,
        weightKg: 8.4,
        medicines: [medicine],
      },
    })
    // A draft is only looked at.
    expect((await issue(asked)).status).toBe(409)
    expect(renderer.asked).toEqual([])

    await post(`/prescriptions/${draft.id}/issue`, draft.version)
    expect((await says(asked)).contents).toMatchObject({ isDraft: false, issuedOn: dateInBaku(0) })
  })

  it('issues a document: printed from the same contents, stored under the practice, and kept as it was', async () => {
    const { visit, prescription, asked } = await prescribed()
    const document = await issued(asked, { language: 'ru' })
    expect(document).toEqual({
      id: expect.any(String),
      kind: 'prescription',
      language: 'ru',
      issuedAt: expect.any(String),
      issuedBy: { id: desk.userId, displayName: 'Aysel Quliyeva' },
      visitId: visit.id,
      invoiceNumber: null,
    })
    const { contents: said } = await says(asked)
    expect(renderer.asked).toEqual([
      { contents: said, language: 'ru', templateVersion: DOCUMENT_TEMPLATE_VERSION, logo: null },
    ])

    const path = `/vetora-test/${practice.practiceId}/${document.id}`
    const stored = storage.stored.get(path)
    expect(stored).toMatchObject({ type: 'application/pdf', signed: true })
    const { rows } = await migrator.query(`select * from ${schema()}.issued_document where id = $1`, [document.id])
    expect(rows).toMatchObject([
      {
        patient_id: visit.patientId,
        client_id: visit.clientId,
        encounter_id: visit.id,
        prescription_id: prescription.id,
        invoice_id: null,
        template_version: DOCUMENT_TEMPLATE_VERSION,
        storage_key: `${practice.practiceId}/${document.id}`,
        sha256: createHash('sha256')
          .update(stored?.bytes ?? '')
          .digest('hex'),
        issued_by: desk.userId,
        created_by: desk.userId,
      },
    ])

    const response = await practice.request(desk, `/documents/${document.id}/link`)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const { url } = await answered<FileLink>(response)
    expect(new URL(url).pathname).toBe(path)
    expect(Buffer.from(await (await fetch(url)).arrayBuffer())).toEqual(stored?.bytes)
    expect((await practice.request(desk, `/documents/${uuidv7()}/link`)).status).toBe(404)
  })

  it('the same contents in the same language are the same document, however often it is asked for; another language, or a change, is another', async () => {
    const { visit, asked } = await prescribed()
    const answers = await Promise.all([1, 2, 3, 4].map(() => issued(asked)))
    expect(new Set(answers.map(({ id }) => id)).size).toBe(1)
    expect(await issued(asked, { login: vet })).toEqual(answers[0])
    const russian = await issued(asked, { language: 'ru' })
    // The client gets another name to print, a document as it was issued does not.
    await migrator.query(`update ${schema()}.client set last_name = 'Quliyeva' where id = $1`, [visit.clientId])
    const renamed = await issued(asked)
    const expected = [renamed.id, russian.id, answers[0]?.id]
    expect((await listOf(`visitId=${visit.id}`)).map(({ id }) => id)).toEqual(expected)
    expect((await listOf(`patientId=${visit.patientId}`)).map(({ id }) => id)).toEqual(expected)
    expect(await listOf(`patientId=${uuidv7()}`)).toEqual([])
  })

  it('issues nothing when the renderer or the storage does not answer, and does when they are back', async () => {
    const { visit, asked } = await prescribed()
    renderer.answer = 500
    expect((await issue(asked)).status).toBe(503)
    // A renderer still on the version before.
    renderer.answer = 409
    expect((await issue(asked)).status).toBe(503)
    renderer.answer = 200
    storage.down = true
    expect((await issue(asked)).status).toBe(503)
    expect(await listOf(`visitId=${visit.id}`)).toEqual([])
    storage.down = false
    const document = await issued(asked)
    expect(await listOf(`visitId=${visit.id}`)).toEqual([document])
  })

  it('logs that a document was not printed or not stored, and nothing of what it says', async () => {
    const { asked } = await prescribed()
    const lines: string[] = []
    const captured = pino({ level: 'trace' }, { write: (text: string) => void lines.push(text) })
    vi.spyOn(log, 'child').mockImplementation((bindings) => captured.child(bindings) as never)
    try {
      renderer.answer = 500
      await issue(asked)
      renderer.answer = 200
      storage.down = true
      await issue(asked)
      storage.down = false
      await issued(asked)
    } finally {
      vi.restoreAllMocks()
    }
    const logged = lines.join('')
    expect(logged).toMatch(/could not be printed.*could not be stored/s)
    expect(logged).toMatch(/"requestId":"[^"]+"/)
    expect(logged).not.toMatch(/Aysel|Məmmədova|Şəkər|Amoks|yeməklə|\+994/)
  })

  it('has nothing to print of what is not there, or of a cancelled prescription, whose issued document stays', async () => {
    const id = uuidv7()
    for (const document of [
      { kind: 'prescription', prescriptionId: id },
      { kind: 'discharge_summary', visitId: id },
      { kind: 'invoice', invoiceId: id },
      { kind: 'vaccination_certificate', patientId: id },
      { kind: 'consent_form', patientId: id, visitId: null, scope: 'surgery', procedure: 'Kastrasiya' },
    ] as const) {
      expect((await contents(document)).status, document.kind).toBe(404)
      expect((await issue(document)).status, document.kind).toBe(404)
    }
    const { visit, prescription, asked } = await prescribed()
    const document = await issued(asked)
    await post(`/prescriptions/${prescription.id}/cancel`, prescription.version, vet, { reason: 'Səhv dərman' })
    expect((await contents(asked)).status).toBe(409)
    expect((await issue(asked)).status).toBe(409)
    expect(await listOf(`visitId=${visit.id}`)).toEqual([document])
  })

  it('a discharge summary reads the amended note, the readings, the issued medicines and the next visit', async () => {
    const visit = await visited()
    const asked = { kind: 'discharge_summary', visitId: visit.id } as const
    const reads = () => says(asked).then(({ contents }) => contents)
    const record = `/visits/${visit.id}`
    for (const [kind, value, unit] of [
      ['weight', 9, 'kg'],
      ['weight', 8.4, 'kg'],
      ['temperature', 38.6, '°C'],
    ] as const) {
      await put(`${record}/observations/${uuidv7()}`, { kind, value, unit })
    }
    await put(`${record}/diagnoses/${uuidv7()}`, { text: 'Otitis externa', kind: 'definitive', problemId: null })
    const note = {
      reasonForVisit: 'Qulağını qaşıyır',
      anamnesis: 'yalnız klinika üçün',
      examination: '',
      diagnosis: '',
      treatment: 'Surolan 5 damcı',
      recommendations: 'Qulağı quru saxlayın',
    }
    const before = await read<Visit>(record)
    const saved = await put<Visit>(`${record}/note`, note, vet, before.version)
    const draft = await drafted(visit.id)
    await post(`/prescriptions/${draft.id}/issue`, draft.version)
    const wrong = await drafted(visit.id)
    const { version } = await post<Prescription>(`/prescriptions/${wrong.id}/issue`, wrong.version)
    await post(`/prescriptions/${wrong.id}/cancel`, version, vet, { reason: 'Səhv dərman' })

    const first = await reads()
    expect(first).toEqual({
      kind: 'discharge_summary',
      clinic,
      isDraft: true,
      visitOn: dateInBaku(0),
      veterinarian: 'Leyla Həsənova',
      client: aysel,
      patient: shakar,
      weightKg: 8.4,
      temperatureC: 38.6,
      diagnoses: [{ text: 'Otitis externa', kind: 'definitive' }],
      diagnosis: '',
      treatment: 'Surolan 5 damcı',
      recommendations: 'Qulağı quru saxlayın',
      medicines: [expect.objectContaining({ id: draft.lines[0]?.id, note: 'yeməklə' })],
      nextVisit: null,
    })
    expect((await issue(asked)).status).toBe(409)

    await post(`${record}/complete`, saved.version)
    await put(`${record}/amendments/${uuidv7()}`, {
      section: 'treatment',
      priorText: note.treatment,
      newText: 'Surolan 3 damcı',
      reason: 'Səhv doza',
    })
    await put(`${record}/recheck`, { recheck: { dueOn: dateInBaku(10), reason: 'Qulağa baxış' } })
    expect(await reads()).toMatchObject({
      isDraft: false,
      treatment: 'Surolan 3 damcı',
      nextVisit: { on: dateInBaku(10), at: null, type: null, reason: 'Qulağa baxış' },
    })

    // An appointment is the next visit itself.
    const setup = await read<ScheduleSetup>('/schedule/setup')
    const type = setup.types[0] as ScheduleSetup['types'][number]
    await put<Appointment>(
      `/appointments/${uuidv7()}`,
      {
        patientId: visit.patientId,
        clientId: visit.clientId,
        typeId: type.id,
        veterinarianId: vet.userId,
        day: dateInBaku(9),
        time: '10:00',
        roomId: null,
        reason: 'heç yerdə çap olunmur',
        notes: '',
      },
      desk,
    )
    expect(await reads()).toMatchObject({
      nextVisit: { on: dateInBaku(9), at: '10:00', type: type.name, reason: null },
    })
    expect(await issued(asked)).toMatchObject({ kind: 'discharge_summary', visitId: visit.id })
    expect(JSON.stringify(renderer.asked)).not.toMatch(/yalnız klinika üçün|heç yerdə/)
  })

  it('a recheck is the next visit only while it stands: not for the dead', async () => {
    const visit = await visited()
    const asked = { kind: 'discharge_summary', visitId: visit.id } as const
    await put(`/visits/${visit.id}/recheck`, { recheck: { dueOn: dateInBaku(10), reason: '' } })
    expect((await says(asked)).contents).toMatchObject({ nextVisit: { on: dateInBaku(10) } })
    await migrator.query(`update ${schema()}.patient set life_status = 'deceased', deceased_on = $2 where id = $1`, [
      visit.patientId,
      dateInBaku(0),
    ])
    expect((await says(asked)).contents).toMatchObject({ nextVisit: null })
  })

  /** The rabies protocol, as the patient's page offers it. */
  const rabiesOf = async (patientId: string) =>
    (await read<PatientPreventive>(`/patients/${patientId}/preventive`)).protocols.find(
      ({ name }) => name.en === 'Rabies',
    )?.id as string
  const vaccinate = async (visit: { id: string; patientId: string }, by: Login) =>
    put(
      `/visits/${visit.id}/administrations/${uuidv7()}`,
      {
        productId: products.rabies,
        lotId: lot.id,
        given: { dose: 1, route: 'subcutaneous' },
        quantity: 1,
        schedule: { protocolId: await rabiesOf(visit.patientId), nextDueOn: dateInBaku(365) },
      },
      by,
    )

  it("an invoice says what it charges, its number, what is paid, and a vaccine's batch; a void one cannot be printed", async () => {
    const visit = await visited()
    await vaccinate(visit, vet)
    const { invoice: draft } = await read<{ invoice: Invoice }>(`/visits/${visit.id}/invoice`)
    const asked = { kind: 'invoice', invoiceId: draft.id } as const
    expect((await says(asked)).contents).toMatchObject({ isDraft: true, number: null, issuedOn: null })
    expect((await issue(asked)).status).toBe(409)
    const standing = await post<Invoice>(`/invoices/${draft.id}/issue`, draft.version, desk)
    expect(await says(asked)).toEqual({
      language: 'az',
      logo: null,
      contents: {
        kind: 'invoice',
        clinic,
        isDraft: false,
        number: standing.number,
        issuedOn: dateInBaku(0),
        currency: 'AZN',
        client: aysel,
        patient: shakar,
        veterinarian: 'Leyla Həsənova',
        lines: [
          {
            id: standing.lines[0]?.id,
            description: { az: null, ru: null, en: 'Nobivac Rabies' },
            quantity: 1,
            unit: 'ampoule',
            unitPriceMinor: 1500,
            grossMinor: 1500,
            discount: null,
            totalMinor: 1500,
            batchNumber: lot.number,
          },
        ],
        subtotalMinor: 1500,
        discount: null,
        totalMinor: 1500,
        paidMinor: 0,
        remainderMinor: 1500,
      },
    })
    const document = await issued(asked)
    expect(document.invoiceNumber).toBe(standing.number)
    expect(await listOf(`invoiceId=${draft.id}`)).toEqual([document])
    // Another payment makes another document: what is paid is on it.
    await put(`/invoices/${draft.id}/payments/${uuidv7()}`, payment(500, 1500), desk, standing.version)
    expect((await issued(asked)).id).not.toBe(document.id)

    await post(`/invoices/${draft.id}/correct`, (await read<Invoice>(`/invoices/${draft.id}`)).version, desk, {
      id: uuidv7(),
      reason: 'Səhv',
    })
    expect((await contents(asked)).status).toBe(409)
    expect(await listOf(`invoiceId=${draft.id}`)).toHaveLength(2)
  })
  const payment = (amountMinor: number, owedMinor: number) => ({
    amountMinor,
    owedMinor,
    method: 'cash',
    receivedMinor: null,
    fiscalReceiptNumber: null,
  })

  it("a sale to nobody prints in the practice's own language, with no client and no patient", async () => {
    const id = uuidv7()
    await put(
      `/invoices/${id}`,
      { visitId: null, clientId: null, line: { id: uuidv7(), productId: products.rabies, quantity: 2 } },
      desk,
    )
    expect(await says({ kind: 'invoice', invoiceId: id })).toMatchObject({
      language: 'az',
      logo: null,
      contents: { isDraft: true, client: null, patient: null, veterinarian: null, lines: [{ batchNumber: null }] },
    })
  })

  it('a certificate lists the vaccinations, given here and elsewhere, signed by the vet who prints it; none, no certificate', async () => {
    const visit = await visited()
    const asked = { kind: 'vaccination_certificate', patientId: visit.patientId } as const
    expect((await says(asked)).contents).toMatchObject({ vaccinations: [] })
    expect((await issue(asked)).status).toBe(409)

    // The assistant gives it; the visit's vet is who the certificate names.
    await vaccinate(visit, assistant)
    const protocolId = await rabiesOf(visit.patientId)
    const elsewhere = { protocolId, givenOn: dateInBaku(-400), nextDueOn: dateInBaku(-35) }
    await put(`/patients/${visit.patientId}/preventive/${uuidv7()}`, {
      ...elsewhere,
      product: 'Rabisin',
      batchNumber: 'P-7',
    })
    const deworming = (await read<PatientPreventive>(`/patients/${visit.patientId}/preventive`)).protocols.find(
      ({ name }) => name.en === 'Deworming',
    )?.id
    await put(`/patients/${visit.patientId}/preventive/${uuidv7()}`, {
      protocolId: deworming,
      givenOn: dateInBaku(0),
      nextDueOn: null,
      product: 'Drontal',
      batchNumber: '',
    })
    const protocol = { az: 'Quduzluq', ru: 'Бешенство', en: 'Rabies' }
    expect((await says(asked, vet)).contents).toEqual({
      kind: 'vaccination_certificate',
      clinic,
      isDraft: false,
      issuedOn: dateInBaku(0),
      veterinarian: 'Leyla Həsənova',
      client: aysel,
      patient: shakar,
      vaccinations: [
        {
          id: expect.any(String),
          givenOn: dateInBaku(0),
          nextDueOn: dateInBaku(365),
          protocol,
          product: { az: null, ru: null, en: 'Nobivac Rabies' },
          batchNumber: lot.number,
          veterinarian: 'Leyla Həsənova',
        },
        {
          id: expect.any(String),
          givenOn: elsewhere.givenOn,
          nextDueOn: elsewhere.nextDueOn,
          protocol,
          product: { az: 'Rabisin', ru: 'Rabisin', en: 'Rabisin' },
          batchNumber: 'P-7',
          veterinarian: null,
        },
      ],
    })
    // The desk prints it for a vet to sign.
    expect((await says(asked)).contents).toMatchObject({ veterinarian: null })
    expect(await issued(asked)).toMatchObject({ visitId: null })
  })

  it('a consent form says what the client consents to, at a visit of the same patient or away from one', async () => {
    const [visit, other] = [await visited(), await visited()]
    const asked = {
      kind: 'consent_form',
      patientId: visit.patientId,
      visitId: visit.id,
      scope: 'surgery',
      procedure: ' Kastrasiya ',
    } as const
    expect((await says(asked, vet)).contents).toEqual({
      kind: 'consent_form',
      clinic,
      isDraft: false,
      issuedOn: dateInBaku(0),
      veterinarian: 'Leyla Həsənova',
      client: aysel,
      patient: shakar,
      scope: 'surgery',
      procedure: 'Kastrasiya',
    })
    expect((await contents({ ...asked, visitId: other.id })).status).toBe(404)
    expect((await contents({ ...asked, procedure: ' ' })).status).toBe(400)
    const atVisit = await issued(asked)
    const away = await issued({ ...asked, visitId: null })
    expect(atVisit.visitId).toBe(visit.id)
    expect((await listOf(`patientId=${visit.patientId}`)).map(({ id }) => id)).toEqual([away.id, atVisit.id])
    expect(await listOf(`visitId=${visit.id}`)).toEqual([atVisit])
  })

  it("a branch's own address and phone go before the practice's, those of the branch it was written at", async () => {
    const { visit, asked } = await prescribed()
    const set = (address: string | null) =>
      migrator.query(`update ${schema()}.location set address = $1 where id = $2`, [address, practice.locationId])
    await set('Gəncə, Atatürk 5')
    expect((await says(asked)).contents.clinic).toEqual({ ...clinic, address: 'Gəncə, Atatürk 5' })
    // At another branch the same prescription is the same document; a certificate is of where it is printed.
    const branch = uuidv7()
    await migrator.query(
      `insert into ${schema()}.location (id, name, address) values ($1, 'Gənclik', 'Bakı, Gənclik 7')`,
      [branch],
    )
    const from = async (document: DocumentRequest) => {
      const body = { method: 'POST' as const, body: document, location: branch }
      return (await answered<DocumentPreview>(await practice.request(desk, '/documents/contents', body))).contents
    }
    expect((await from(asked)).clinic.address).toBe('Gəncə, Atatürk 5')
    const certificate = { kind: 'vaccination_certificate', patientId: visit.patientId } as const
    expect((await from(certificate)).clinic.address).toBe('Bakı, Gənclik 7')
    await set(null)
  })

  it('a groomer reads and issues none, and a list is of one thing', async () => {
    const { visit, asked } = await prescribed()
    expect((await contents(asked, groomer)).status).toBe(403)
    expect((await issue(asked, { login: groomer })).status).toBe(403)
    expect((await practice.request(groomer, `/documents?visitId=${visit.id}`)).status).toBe(403)
    expect((await practice.request(desk, '/documents')).status).toBe(400)
    expect((await practice.request(desk, `/documents?visitId=${visit.id}&patientId=${visit.patientId}`)).status).toBe(
      400,
    )
  })
})
