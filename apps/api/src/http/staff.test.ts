import type { Me, Staff, StaffMember, TemporaryPassword, TwoFactorSetup } from '@vetora/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from '../platform/db/migrator.js'
import {
  connectTestClient,
  databaseTestsEnabled,
  escapeIdentifier as ident,
  resetTestDatabase,
  TEST_PASSWORD,
  type TestClient,
  type TestDatabaseUrls,
  testDatabaseUrls,
} from '../platform/db/test-support.js'
import { uuidv7 } from '../platform/ids.js'
import {
  type ApiPractice,
  call,
  codeOf,
  type Login,
  provisionApiPractice,
  refusal,
  sessionCookie,
  signIn,
} from '../test-support.js'

describe.skipIf(!databaseTestsEnabled())('the staff and their logins (#102; ADR 0020, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  let other: ApiPractice

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'staff.test')
    practice = await provisionApiPractice(urls)
    other = await provisionApiPractice(urls)
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
    await other?.drop()
    await migrator?.end()
  })

  const add = (body: { handle: string; displayName: string; roles: string[] }, id = uuidv7()) =>
    practice.request(practice.manager, `/staff/${id}`, { method: 'PUT', body })
  const act = (id: string, what: string, login: Login = practice.manager) =>
    practice.request(login, `/staff/${id}/login`, { method: 'POST', body: { act: what } })
  const change = (member: StaffMember, body: { displayName: string; roles: string[] }, version = member.version) =>
    practice.request(practice.manager, `/staff/${member.id}/details`, {
      method: 'PUT',
      body,
      headers: { 'if-match': `"${version}"` },
    })
  const staffMember = async (id: string) => {
    const { staff } = (await (await practice.request(practice.manager, '/staff')).json()) as Staff
    return staff.find((member) => member.id === id) as StaffMember
  }
  const me = async (cookie: string) => (await (await call('/api/me', { cookie })).json()) as Me

  it('adds a colleague, whose first password is shown once and replaced by them before anything else (stories 3 and 4)', async () => {
    const id = uuidv7()

    const added = await add({ handle: 'Aysel', displayName: ' Aysel Quliyeva ', roles: ['receptionist'] }, id)

    expect(added.status).toBe(200)
    const { password } = (await added.json()) as TemporaryPassword
    expect(password).toMatch(/^[a-z2-9]{12}$/)
    expect(await staffMember(id)).toEqual({
      id,
      handle: 'aysel',
      displayName: 'Aysel Quliyeva',
      roles: ['receptionist'],
      active: true,
      lockedUntil: null,
      temporaryPassword: true,
      twoFactor: false,
      hasPin: false,
      version: 1,
    })
    // The manager is named on the row (IN-1).
    const audit = await migrator.query(
      `select action, actor_id, source from ${ident(practice.schema)}.audit_event where row_id = $1`,
      [id],
    )
    expect(audit.rows).toEqual([{ action: 'insert', actor_id: practice.manager.userId, source: 'request' }])

    const signedIn = await signIn(practice.slug, 'aysel', password)
    const aysel: Login = { userId: id, handle: 'aysel', password, cookie: sessionCookie(signedIn) }
    expect((await me(aysel.cookie)).mustDo).toBe('choosePassword')
    // Nor is anything set up for later with a password two people know.
    for (const [path, method, body] of [
      ['/api/me/pin', 'PUT', { password, pin: '4071' }],
      ['/api/me/two-factor', 'POST', { password }],
    ] as const) {
      const early = await call(path, { method, body, cookie: aysel.cookie })
      expect(await refusal(early)).toMatchObject({ status: 409, title: 'Choose your own password first' })
    }
    expect(await refusal(await practice.request(aysel, '/species'))).toMatchObject({
      status: 403,
      title: 'Choose your own password first',
    })
    const chosen = await call('/api/me/password', {
      method: 'PUT',
      body: { current: password, password: 'only I know this one' },
      cookie: aysel.cookie,
    })
    expect(chosen.status).toBe(204)
    expect((await me(aysel.cookie)).mustDo).toBeNull()
    expect((await practice.request(aysel, '/species')).status).toBe(200)
    expect((await staffMember(id)).temporaryPassword).toBe(false)
  })

  it('answers the same request again with another password while nobody has replaced the first, and refuses a username that is taken', async () => {
    const id = uuidv7()
    const body = { handle: 'again', displayName: 'Again', roles: ['assistant'] }
    const first = (await (await add(body, id)).json()) as TemporaryPassword

    const second = await add(body, id)

    expect(second.status).toBe(200)
    const { password } = (await second.json()) as TemporaryPassword
    expect(password).not.toBe(first.password)
    expect((await signIn(practice.slug, 'again', first.password)).status).toBe(401)
    expect((await signIn(practice.slug, 'again', password)).status).toBe(204)
    expect(await refusal(await add(body))).toMatchObject({ status: 409, title: 'Username taken' })
    const taken = await add({ ...body, handle: 'another' }, id)
    expect(await refusal(taken)).toMatchObject({ status: 409, title: 'Already added' })
    // The answer was lost and the roles were put right meanwhile: the first request stands, and the list shows it.
    const corrected = await add({ ...body, roles: ['receptionist'] }, id)
    expect(await refusal(corrected)).toMatchObject({ status: 409, title: 'Already added' })
    expect((await staffMember(id)).roles).toEqual(['assistant'])
    expect(await refusal(await add({ ...body, handle: 'far' }, other.manager.userId))).toMatchObject({
      status: 409,
      title: 'Already added',
    })
    expect((await add({ ...body, handle: 'Two words' })).status).toBe(400)
    expect((await add({ ...body, handle: 'nobody', roles: [] })).status).toBe(400)
  })

  it("changes a colleague's name and roles, which hold from their next request; a stale change answers 412 (story 4)", async () => {
    const vet = await practice.addStaff('dr.new', ['groomer'])
    expect((await practice.request(vet, '/species')).status).toBe(403)
    const before = await staffMember(vet.userId)

    expect((await change(before, { displayName: 'Dr New', roles: ['receptionist', 'veterinarian'] })).status).toBe(204)

    expect((await practice.request(vet, '/species')).status).toBe(200)
    expect(await me(vet.cookie)).toMatchObject({
      displayName: 'Dr New',
      practice: { roles: ['veterinarian', 'receptionist'] },
    })
    expect((await change(before, { displayName: 'Late', roles: ['groomer'] })).status).toBe(412)
    const nobody = { ...before, id: uuidv7() }
    expect((await change(nobody, { displayName: 'X', roles: ['groomer'] })).status).toBe(404)
  })

  it('a closed login signs in nowhere and its sessions end, its name staying on the list; open again, it works as before (story 5)', async () => {
    const vet = await practice.addStaff('dr.gone', ['veterinarian'])

    expect((await act(vet.userId, 'close')).status).toBe(204)
    expect((await act(vet.userId, 'close')).status).toBe(204)

    expect((await practice.request(vet, '/species')).status).toBe(401)
    expect((await signIn(practice.slug, 'dr.gone', TEST_PASSWORD)).status).toBe(401)
    expect(await staffMember(vet.userId)).toMatchObject({ active: false, roles: ['veterinarian'] })
    const { veterinarians } = (await (await practice.request(practice.manager, '/schedule/setup')).json()) as {
      veterinarians: { id: string }[]
    }
    expect(veterinarians.map(({ id }) => id)).not.toContain(vet.userId)

    expect((await act(vet.userId, 'open')).status).toBe(204)
    expect((await signIn(practice.slug, 'dr.gone', TEST_PASSWORD)).status).toBe(204)
  })

  it('locks the computer a person was on when their login is closed or their password reset, and their PIN is gone (ADR 0019)', async () => {
    const desk = await practice.addStaff('desk.lock', ['receptionist'])
    const vet = await practice.addStaff('dr.lock', ['veterinarian'])
    const pin = (login: Login) =>
      call('/api/me/pin', { method: 'PUT', body: { password: TEST_PASSWORD, pin: '4071' }, cookie: login.cookie })
    await pin(vet)
    const open = () =>
      call('/api/lock/open', { method: 'POST', body: { personId: vet.userId, pin: '4071' }, cookie: desk.cookie })

    expect((await open()).status).toBe(204)
    await act(vet.userId, 'close')
    expect((await call('/api/me', { cookie: desk.cookie })).status).toBe(423)
    expect((await open()).status).toBe(403)

    await act(vet.userId, 'open')
    expect((await open()).status).toBe(204)
    const reset = await practice.request(practice.manager, `/staff/${vet.userId}/password`, { method: 'POST' })
    expect(reset.status).toBe(200)
    expect((await call('/api/me', { cookie: desk.cookie })).status).toBe(423)
    expect((await open()).status).toBe(403)
    expect(await staffMember(vet.userId)).toMatchObject({ hasPin: false, temporaryPassword: true })
  })

  it('resets a forgotten password, and unlocks a login five wrong ones locked (story 6)', async () => {
    const vet = await practice.addStaff('dr.forgot', ['veterinarian'])
    for (let tries = 0; tries < 5; tries += 1) await signIn(practice.slug, 'dr.forgot', 'a wrong one')
    expect((await signIn(practice.slug, 'dr.forgot', TEST_PASSWORD)).status).toBe(429)
    expect((await staffMember(vet.userId)).lockedUntil).not.toBeNull()

    expect((await act(vet.userId, 'unlock')).status).toBe(204)
    expect((await staffMember(vet.userId)).lockedUntil).toBeNull()
    expect((await signIn(practice.slug, 'dr.forgot', TEST_PASSWORD)).status).toBe(204)

    const reset = await practice.request(practice.manager, `/staff/${vet.userId}/password`, { method: 'POST' })
    const { password } = (await reset.json()) as TemporaryPassword
    expect((await practice.request(vet, '/species')).status).toBe(401)
    expect((await signIn(practice.slug, 'dr.forgot', TEST_PASSWORD)).status).toBe(401)
    expect((await signIn(practice.slug, 'dr.forgot', password)).status).toBe(204)
  })

  it('of two managers who take the role from each other at once, one stays (ADR 0020)', async () => {
    const [one, two] = [await practice.addStaff('one', ['manager']), await practice.addStaff('two', ['manager'])]
    const answers = await Promise.all([act(two.userId, 'close', one), act(one.userId, 'close', two)])
    expect(answers.map(({ status }) => status).sort()).toEqual([204, 403])
    const [first, second] = [await staffMember(one.userId), await staffMember(two.userId)]
    expect([first.active, second.active].filter(Boolean)).toHaveLength(1)
  })

  it("takes a lost phone's app off a colleague and ends their sessions; signing in then asks for the password alone (story 6)", async () => {
    const lost = await practice.addStaff('dr.lost', ['manager'])
    const setUp = await call('/api/me/two-factor', {
      method: 'POST',
      body: { password: TEST_PASSWORD },
      cookie: lost.cookie,
    })
    const { key } = (await setUp.json()) as TwoFactorSetup
    await call('/api/me/two-factor/confirm', { method: 'POST', body: { code: codeOf(key) }, cookie: lost.cookie })
    expect((await staffMember(lost.userId)).twoFactor).toBe(true)
    expect((await signIn(practice.slug, 'dr.lost', TEST_PASSWORD)).status).toBe(202)

    expect((await act(lost.userId, 'removeApp')).status).toBe(204)

    expect((await staffMember(lost.userId)).twoFactor).toBe(false)
    expect((await call('/api/me', { cookie: lost.cookie })).status).toBe(401)
    const again = await signIn(practice.slug, 'dr.lost', TEST_PASSWORD)
    expect(again.status).toBe(204)
    expect(await me(sessionCookie(again))).toMatchObject({ mustDo: 'setUpTwoFactor', practice: { roles: [] } })
  })

  it('never lets a manager take their own role or login away, so a practice always has one; another manager can (ADR 0020)', async () => {
    const self = await staffMember(practice.manager.userId)
    expect((await change(self, { displayName: 'Me', roles: ['veterinarian'] })).status).toBe(409)
    for (const what of ['close', 'removeApp', 'unlock']) expect((await act(self.id, what)).status).toBe(409)
    const reset = await practice.request(practice.manager, `/staff/${self.id}/password`, { method: 'POST' })
    expect(await refusal(reset)).toMatchObject({ status: 409, title: 'Your own login' })
    expect((await change(self, { displayName: 'Me', roles: ['manager', 'veterinarian'] })).status).toBe(204)

    const second = await practice.addStaff('second', ['manager'])
    expect((await act(self.id, 'close', second)).status).toBe(204)
    expect((await act(self.id, 'open', second)).status).toBe(204)
  })

  it('is the manager’s alone, and knows nobody of another practice', async () => {
    const desk = await practice.addStaff('desk.staff', ['receptionist', 'veterinarian', 'assistant', 'groomer'])
    const manager = await practice.addStaff('third', ['manager'])
    expect((await practice.request(desk, '/staff')).status).toBe(403)
    expect((await act(desk.userId, 'close', desk)).status).toBe(403)
    expect((await act(uuidv7(), 'close', manager)).status).toBe(404)
  })
})
