import type { ClinicChange, ClinicSettings, Me } from '@vetora/contracts'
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
  call,
  type Login,
  provisionApiPractice,
  refusal,
  registerPatient,
  startRenderer,
  startStorage,
  testOrigin,
} from '../test-support.js'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7])

describe.skipIf(!databaseTestsEnabled())('the clinic, its logo and its branches (#104; ADR 0020, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  let vet: Login
  let storage: Awaited<ReturnType<typeof startStorage>>
  let renderer: Awaited<ReturnType<typeof startRenderer>>

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'settings.test')
    practice = await provisionApiPractice(urls)
    vet = await practice.addStaff('leyla', ['veterinarian'])
    storage = await startStorage()
    renderer = await startRenderer()
  }, 30_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
    await storage?.close()
    await renderer?.close()
  })

  beforeEach(() => {
    storage.down = false
  })

  const settings = async () => (await (await practice.request(practice.manager, '/settings')).json()) as ClinicSettings
  const details: ClinicChange = {
    displayName: ' Alfa Vet Mərkəzi ',
    legalName: 'Alfa Vet MMC',
    address: 'Nizami küçəsi 45',
    phone: '012 555 01 01',
    taxId: '1234567891',
    lockAfterMinutes: 5,
  }
  const save = (body: object, version: number, login: Login = practice.manager) =>
    practice.request(login, '/settings', { method: 'PUT', body, headers: { 'if-match': `"${version}"` } })
  const logo = (bytes: Buffer, login: Login = practice.manager) => {
    const form = new FormData()
    form.set('file', new File([new Uint8Array(bytes)], 'logo.svg'))
    return app.request(`/api/p/${practice.practiceId}/settings/logo`, {
      method: 'PUT',
      headers: { origin: testOrigin(), cookie: login.cookie, 'vetora-location': practice.locationId },
      body: form,
    })
  }
  const branch = (id: string, body: object) =>
    practice.request(practice.manager, `/locations/${id}`, { method: 'PUT', body })

  it('keeps the details, the phone in one form, and a second save made against the old ones answers 412 (stories 8 and 9)', async () => {
    const before = await settings()

    const saved = await save(details, before.version)

    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({
      ...before,
      ...details,
      displayName: 'Alfa Vet Mərkəzi',
      phone: '+994125550101',
      version: before.version + 1,
    })
    expect(await refusal(await save(details, before.version))).toMatchObject({ status: 412, title: 'Changed since' })
    const me = (await (await call('/api/me', { cookie: vet.cookie })).json()) as Me
    expect(me.practice).toMatchObject({ name: 'Alfa Vet Mərkəzi', lockAfterMinutes: 5 })
    const audit = await migrator.query(
      `select actor_id from ${ident(practice.schema)}.audit_event where table_name = 'practice_settings' order by id desc limit 1`,
    )
    expect(audit.rows).toEqual([{ actor_id: practice.manager.userId }])
  })

  it.each([
    ['a tax number that is not ten digits', { taxId: '12345' }],
    ['no name', { displayName: ' ' }],
    ['a phone that is none', { phone: '12' }],
    ['minutes that are not offered', { lockAfterMinutes: 0 }],
  ])('refuses %s', async (_, wrong) => {
    expect((await save({ ...details, ...wrong }, (await settings()).version)).status).toBe(400)
  })

  it('takes a PNG or a JPEG as the logo by its bytes, replaces it, and refuses anything else and what is too large (story 9)', async () => {
    const set = await logo(PNG)
    expect(set.status).toBe(200)
    const { logoHash } = (await set.json()) as ClinicSettings
    expect(logoHash).toMatch(/^[0-9a-f]{64}$/)
    const shown = await practice.request(practice.manager, '/settings/logo')
    expect(await shown.json()).toEqual({ logo: `data:image/png;base64,${PNG.toString('base64')}` })

    const replaced = (await (await logo(JPEG)).json()) as ClinicSettings
    expect(replaced.logoHash).not.toBe(logoHash)
    // The first is still there, for what was issued with it.
    expect([...storage.stored.keys()].filter((key) => key.includes('/logo-'))).toHaveLength(2)

    expect((await logo(Buffer.from('<svg onload="alert(1)"/>'))).status).toBe(415)
    expect((await logo(Buffer.concat([PNG, Buffer.alloc(500 * 1024)]))).status).toBe(413)
    storage.down = true
    expect((await logo(PNG)).status).toBe(503)
    expect((await settings()).logoHash).toBe(replaced.logoHash)
  })

  it('prints the details and the logo from then on: on the preview and in the PDF, a new logo making a new document (story 9)', async () => {
    const { patientId } = await registerPatient(practice, vet)
    const document = { kind: 'consent_form', patientId, visitId: null, scope: 'surgery', procedure: 'Tikiş' }
    const issue = async () => {
      const issued = await practice.request(vet, '/documents', {
        method: 'POST',
        body: { document, language: 'az' },
      })
      return ((await issued.json()) as { id: string }).id
    }
    await logo(PNG)
    const image = `data:image/png;base64,${PNG.toString('base64')}`
    const preview = await practice.request(vet, '/documents/contents', { method: 'POST', body: document })
    expect(await preview.json()).toMatchObject({
      logo: image,
      contents: { clinic: { name: 'Alfa Vet Mərkəzi', taxId: '1234567891' } },
    })
    // Another logo since is not this document's.
    await logo(JPEG)
    const other = await practice.request(vet, '/documents/contents', { method: 'POST', body: document })
    expect(await other.json()).toMatchObject({ logo: `data:image/jpeg;base64,${JPEG.toString('base64')}` })
    await logo(PNG)
    const first = await issue()
    expect(renderer.asked.at(-1)?.logo).toBe(image)
    expect(await issue()).toBe(first)

    const removed = await practice.request(practice.manager, '/settings/logo', { method: 'DELETE' })
    expect(await removed.json()).toMatchObject({ logoHash: null })
    expect(await issue()).not.toBe(first)
    expect(renderer.asked.at(-1)?.logo).toBeNull()
  })

  it('adds a branch with its Store and its first room, which a request can act at from then on (story 10)', async () => {
    const id = uuidv7()
    const body = { name: 'Gəncə', address: 'Atatürk prospekti 5', phone: null }

    const added = await branch(id, body)
    expect(added.status).toBe(200)
    expect(((await added.json()) as ClinicSettings).branches.at(-1)).toEqual({
      id,
      ...body,
      isDefault: false,
      version: 1,
    })
    expect((await branch(id, body)).status).toBe(200)

    const schema = ident(practice.schema)
    const started = await migrator.query(
      `select (select array_agg(name || '/' || kind) from ${schema}.stock_location where location_id = $1) as places,
              (select array_agg(name) from ${schema}.resource where location_id = $1 and kind = 'room') as rooms`,
      [id],
    )
    expect(started.rows).toEqual([{ places: ['Anbar/store'], rooms: ['1'] }])
    const there = await call(`/api/p/${practice.practiceId}/stock`, {
      cookie: vet.cookie,
      headers: { 'vetora-location': id },
    })
    expect(there.status).toBe(200)
    const again = await branch(uuidv7(), { ...body, name: 'GƏNCƏ ' })
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ errors: [{ path: ['name'], code: 'name_taken' }] })
  })

  it('changes a branch against the version that was read (story 10)', async () => {
    const [first] = (await settings()).branches
    if (!first) throw new Error('the practice has no branch')
    const change = (body: object) =>
      practice.request(practice.manager, `/locations/${first.id}/details`, {
        method: 'PUT',
        body,
        headers: { 'if-match': `"${first.version}"` },
      })
    const body = { name: 'Nəsimi', address: '28 May 12', phone: '0125550102' }
    const changed = (await (await change(body)).json()) as ClinicSettings
    expect(changed.branches[0]).toMatchObject({ name: 'Nəsimi', phone: '+994125550102', isDefault: true })
    expect((await change(body)).status).toBe(412)
    const missing = await practice.request(practice.manager, `/locations/${uuidv7()}/details`, {
      method: 'PUT',
      body: { ...body, name: 'Heç biri' },
      headers: { 'if-match': '"1"' },
    })
    expect(missing.status).toBe(404)
  })

  it('is the manager’s alone', async () => {
    expect((await practice.request(vet, '/settings')).status).toBe(403)
    expect((await save(details, 1, vet)).status).toBe(403)
    expect((await logo(PNG, vet)).status).toBe(403)
  })
})
