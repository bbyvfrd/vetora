import { createHash } from 'node:crypto'
import { FILE_MAX_BYTES, type FileLink, type FileList, LOCATION_HEADER } from '@vetora/contracts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { app } from '../app.js'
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
import {
  type ApiPractice,
  type Login,
  provisionApiPractice,
  registerPatient,
  startStorage,
  testOrigin,
} from '../test-support.js'

/** A patient's files through the API (#87; spec #83, stories 12 and 13; ADR 0016), seam 2, the storage a fake one. */
describe.skipIf(!databaseTestsEnabled())('the files of a patient (#87, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  let storage: Awaited<ReturnType<typeof startStorage>>
  let assistant: Login
  let vet: Login
  let patientId: string
  let clientId: string

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'files.test')
    storage = await startStorage()
    practice = await provisionApiPractice(urls, { name: 'Alfa Vet', timeZone: 'Asia/Baku' })
    vet = await practice.addStaff('leyla', ['veterinarian'])
    assistant = await practice.addStaff('tural', ['assistant'], { name: 'Tural Quliyev' })
  }, 60_000)
  beforeEach(async () => {
    storage.down = false
    ;({ patientId, clientId } = await registerPatient(practice, assistant))
  })
  afterAll(async () => {
    await storage?.close()
    await practice?.drop()
    await migrator?.end()
  })

  const pdf = Buffer.from('%PDF-1.7\nQlükoza 5,4 mmol/l \u0000\u0001\n%%EOF')
  const starts = {
    'image/jpeg': [0xff, 0xd8, 0xff, 0xe0],
    'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    'image/webp': [...Buffer.from('RIFF\u0001\u0002\u0003\u0004WEBPVP8 ')],
  }

  type Sent = { bytes?: Buffer; name?: string; type?: string; kind?: string; visitId?: string; of?: string }
  /** Attach a file as a browser sends the form. */
  function attach(
    id: string,
    {
      bytes = pdf,
      name = 'Reks analiz.pdf',
      type = 'application/pdf',
      kind = 'lab_pdf',
      visitId,
      of = patientId,
    }: Sent = {},
    login = assistant,
  ) {
    const form = new FormData()
    form.set('file', new File([new Uint8Array(bytes)], name, { type }))
    form.set('kind', kind)
    if (visitId) form.set('visitId', visitId)
    return app.request(`/api/p/${practice.practiceId}/patients/${of}/files/${id}`, {
      method: 'PUT',
      body: form,
      headers: { origin: testOrigin(), cookie: login.cookie, [LOCATION_HEADER]: practice.locationId },
    })
  }
  const listed = async (of = patientId) =>
    ((await (await practice.request(vet, `/patients/${of}/files`)).json()) as FileList).files
  const rows = async () =>
    (await migrator.query(`select * from ${ident(practice.schema)}.file where patient_id = $1`, [patientId])).rows

  /** A draft visit of the patient's. */
  async function visited() {
    const id = uuidv7()
    const body = { client: { type: 'existing', id: clientId }, patient: { type: 'existing', id: patientId } }
    expect((await practice.request(vet, `/visits/${id}`, { method: 'PUT', body })).status).toBe(200)
    return id
  }

  it('a lab PDF attached to a visit is stored whole and read back by a link of five minutes, neither naming the file', async () => {
    const [id, visitId] = [uuidv7(), await visited()]
    const answer = await attach(id, { visitId })
    expect(answer.status).toBe(200)
    expect(((await answer.json()) as FileList).files).toEqual([
      {
        id,
        kind: 'lab_pdf',
        name: 'Reks analiz.pdf',
        contentType: 'application/pdf',
        sizeBytes: pdf.length,
        visitId,
        uploadedAt: expect.any(String),
        uploadedBy: { id: assistant.userId, displayName: 'Tural Quliyev' },
      },
    ])
    const path = `/vetora-test/${practice.practiceId}/${id}`
    expect(storage.stored.get(path)).toEqual({
      bytes: pdf,
      type: 'application/pdf',
      sha256: createHash('sha256').update(pdf).digest('hex'),
      signed: true,
    })

    const given = await practice.request(vet, `/patients/${patientId}/files/${id}/link`)
    expect(given.headers.get('cache-control')).toBe('no-store')
    const link = (await given.json()) as FileLink
    const url = new URL(link.url)
    expect(url.pathname).toBe(path)
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300')
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/)
    expect(decodeURIComponent(link.url)).not.toMatch(/Reks|analiz/)
    expect(Date.parse(link.expiresAt) - Date.now()).toBeLessThanOrEqual(300_000)
    expect(Buffer.from(await (await fetch(link.url)).arrayBuffer()).equals(pdf)).toBe(true)
  })

  it.each(Object.entries(starts))('takes %s by its first bytes, whatever the sender calls it', async (type, start) => {
    const id = uuidv7()
    expect(
      (await attach(id, { bytes: Buffer.from([...start, 1, 2, 3]), type: 'text/html', kind: 'photo' })).status,
    ).toBe(200)
    expect(await listed()).toMatchObject([{ id, contentType: type, visitId: null }])
    expect(storage.stored.get(`/vetora-test/${practice.practiceId}/${id}`)?.type).toBe(type)
  })

  it('refuses a page named as a PDF, an empty file and one too large, and nothing of it is kept', async () => {
    const puts = storage.puts
    expect((await attach(uuidv7(), { bytes: Buffer.from('<html><script>'), name: 'analiz.pdf' })).status).toBe(415)
    expect((await attach(uuidv7(), { bytes: Buffer.alloc(0) })).status).toBe(415)
    const most = Buffer.alloc(FILE_MAX_BYTES, pdf.subarray(0, 8))
    expect((await attach(uuidv7(), { bytes: Buffer.concat([most, Buffer.from('1')]) })).status).toBe(413)
    expect((await attach(uuidv7(), { bytes: Buffer.concat([most, most]) })).status).toBe(413)
    expect(storage.puts).toBe(puts)
    expect(await rows()).toEqual([])
    // As large as may be is taken.
    expect((await attach(uuidv7(), { bytes: most })).status).toBe(200)
    // A form without its file or with a kind there is not says what is wrong.
    expect((await attach(uuidv7(), { kind: 'letterhead' })).status).toBe(400)
  })

  it('a form that cannot be read, or one from nowhere, is refused before the practice is touched', async () => {
    const send = (headers: Record<string, string>, body = '--x\r\nContent-Dis') =>
      app.request(`/api/p/${practice.practiceId}/patients/${patientId}/files/${uuidv7()}`, {
        method: 'PUT',
        body,
        headers: { origin: testOrigin(), cookie: assistant.cookie, [LOCATION_HEADER]: practice.locationId, ...headers },
      })
    expect((await send({ 'content-type': 'multipart/form-data' })).status).toBe(400)
    expect((await send({ 'content-type': 'multipart/form-data; boundary=x' })).status).toBe(400)
    expect((await send({ 'content-type': 'application/json' }, '{}')).status).toBe(400)
    expect((await send({ 'content-type': 'multipart/form-data; boundary=x', [LOCATION_HEADER]: '' })).status).toBe(400)
  })

  it('a long name keeps its end, whole characters of it', async () => {
    await attach(uuidv7(), { name: `${'🐶'.repeat(300)}.pdf` })
    expect(await listed()).toMatchObject([{ name: `${'🐶'.repeat(251)}.pdf` }])
  })

  it('more files at once than may be stored at once all arrive', async () => {
    const answers = await Promise.all(Array.from({ length: 8 }, () => attach(uuidv7())))
    expect(answers.map(({ status }) => status)).toEqual(Array(8).fill(200))
    expect(await listed()).toHaveLength(8)
  })

  it('the same request again changes nothing, and another file under its id is refused', async () => {
    const id = uuidv7()
    await attach(id)
    const puts = storage.puts
    expect((await attach(id)).status).toBe(200)
    expect((await attach(id, { kind: 'document' })).status).toBe(409)
    expect((await attach(id, { bytes: Buffer.from('%PDF-1.4 other') })).status).toBe(409)
    expect(storage.puts).toBe(puts)
    expect(await listed()).toHaveLength(1)
  })

  it('a storage that does not answer leaves no row, and the same request works once it does', async () => {
    const id = uuidv7()
    storage.down = true
    expect((await attach(id)).status).toBe(503)
    expect(await rows()).toEqual([])
    storage.down = false
    expect((await attach(id)).status).toBe(200)
    expect(await listed()).toHaveLength(1)
  })

  it('names a patient of the practice and a visit only of that patient', async () => {
    const visitId = await visited()
    const other = await registerPatient(practice, assistant)
    expect((await attach(uuidv7(), { visitId, of: other.patientId })).status).toBe(404)
    const cancelled = await practice.request(vet, `/visits/${visitId}/cancel`, {
      method: 'POST',
      headers: { 'if-match': '"1"' },
    })
    expect(cancelled.status).toBeLessThan(300)
    expect((await attach(uuidv7(), { visitId })).status).toBe(404)
    expect((await attach(uuidv7(), { of: uuidv7() })).status).toBe(404)
    expect((await practice.request(vet, `/patients/${uuidv7()}/files`)).status).toBe(404)
    expect(await listed(other.patientId)).toEqual([])
  })

  it('one attached by mistake is taken off by whoever is there: no list and no link, and the record stays', async () => {
    const id = uuidv7()
    await attach(id)
    const other = await registerPatient(practice, assistant)
    const remove = (of = patientId) => practice.request(vet, `/patients/${of}/files/${id}/remove`, { method: 'POST' })
    expect((await remove(other.patientId)).status).toBe(404)
    expect(await (await remove()).json()).toEqual({ files: [] })
    expect((await remove()).status).toBe(200)
    // The same upload sent again would say it is attached, which it is not.
    expect((await attach(id)).status).toBe(409)
    expect((await practice.request(vet, `/patients/${patientId}/files/${id}/link`)).status).toBe(404)
    expect(await rows()).toMatchObject([{ id, removed_by: vet.userId }])
    expect(storage.stored.has(`/vetora-test/${practice.practiceId}/${id}`)).toBe(true)
  })

  it('a groomer neither attaches nor reads, and nobody without a session is listened to', async () => {
    const groomer = await practice.addStaff(`groomer${Date.now()}`, ['groomer'])
    expect((await attach(uuidv7(), {}, groomer)).status).toBe(403)
    expect((await practice.request(groomer, `/patients/${patientId}/files`)).status).toBe(403)
    expect((await attach(uuidv7(), {}, { ...assistant, cookie: '' })).status).toBe(401)
  })
})
