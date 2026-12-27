import type { LockPeople, Me } from '@vetora/contracts'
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
import {
  type ApiPractice,
  call,
  type Login,
  provisionApiPractice,
  refusal,
  registerPatient,
  signedIn,
  signIn,
} from '../test-support.js'

describe.skipIf(!databaseTestsEnabled())('the lock on a shared computer (#103; ADR 0019, seam 2)', () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice
  let other: ApiPractice
  let desk: Login
  let vet: Login
  let director: Login

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'lock.test')
    practice = await provisionApiPractice(urls)
    other = await provisionApiPractice(urls)
    desk = await practice.addStaff('desk', ['receptionist'], { name: 'Aysel' })
    vet = await practice.addStaff('dr.leyla', ['veterinarian'], { name: 'Leyla' })
    director = await practice.addStaff('dr.boss', ['manager', 'veterinarian'], { name: 'Boss' })
    await practice.addStaff('no.pin', ['receptionist'])
    for (const [login, pin] of [
      [desk, '2580'],
      [vet, '4071'],
      [director, '906142'],
    ] as const) {
      expect((await setPin(login, pin)).status).toBe(204)
    }
  }, 60_000)

  afterAll(async () => {
    await practice?.drop()
    await other?.drop()
    await migrator?.end()
  })

  const setPin = (login: Login, pin: string, password = TEST_PASSWORD) =>
    call('/api/me/pin', { method: 'PUT', body: { password, pin }, cookie: login.cookie })
  const lock = (login: Login) => call('/api/lock', { method: 'PUT', cookie: login.cookie })
  const open = (login: Login, personId: string, pin: string) =>
    call('/api/lock/open', { method: 'POST', body: { personId, pin }, cookie: login.cookie })
  const me = async (login: Login) => (await (await call('/api/me', { cookie: login.cookie })).json()) as Me
  /** The reception's computer: signed in to in the morning, as `login`. */
  const computerOf = (login: Login) => signedIn(practice.slug, login.handle, login.password, login.userId)

  it('takes a PIN of 4 to 6 digits, not an obvious one, with the password; who has none can lock nobody out (story 7)', async () => {
    for (const pin of ['123', '1234567', '12a4', '1111', '1234', '987654']) {
      expect((await setPin(desk, pin)).status, pin).toBe(400)
    }
    expect(await refusal(await setPin(desk, '2580', 'not my password'))).toMatchObject({
      status: 403,
      title: 'Wrong password',
    })
    expect(await me(desk)).toMatchObject({ hasPin: true, signedInThemselves: true })
    // Someone whose only role is manager would have none after a PIN.
    expect((await setPin(practice.manager, '2580')).status).toBe(409)
    const kept = await migrator.query('select hash from control.staff_pin where user_id = $1', [desk.userId])
    expect(kept.rows[0]?.hash).not.toContain('2580')
  })

  it('a locked computer answers 423 everywhere but the lock screen, which names the people with a PIN and no manager role (story 8)', async () => {
    const computer = await computerOf(desk)

    expect((await lock(computer)).status).toBe(204)
    expect((await lock(computer)).status).toBe(204)

    expect(await refusal(await call('/api/me', { cookie: computer.cookie }))).toMatchObject({
      status: 423,
      title: 'Locked',
    })
    expect((await practice.request(computer, '/species')).status).toBe(423)
    expect((await practice.request(computer, '/events')).status).toBe(423)
    expect((await call('/api/auth/get-session', { cookie: computer.cookie })).status).toBe(423)
    expect((await setPin(computer, '7391')).status).toBe(423)
    const asked = await call('/api/lock/people', { cookie: computer.cookie })
    const { clinic, people } = (await asked.json()) as LockPeople
    expect(clinic).not.toBe('')
    expect(people.map(({ displayName, roles }) => [displayName, roles]).sort()).toEqual([
      ['Aysel', ['receptionist']],
      ['Boss', ['veterinarian']],
      ['Leyla', ['veterinarian']],
    ])
    expect((await call('/api/lock/people')).status).toBe(401)
    // It can still be signed out of.
    expect((await call('/api/auth/sign-out', { method: 'POST', body: {}, cookie: computer.cookie })).status).toBe(204)
  })

  it('whoever gives their PIN goes on as themselves on the same session: their name, their roles, and their name on what is written (story 7; IN-1)', async () => {
    const computer = await computerOf(desk)
    await lock(computer)

    expect((await open(computer, vet.userId, '4071')).status).toBe(204)

    expect(await me(computer)).toMatchObject({
      id: vet.userId,
      displayName: 'Leyla',
      signedInThemselves: false,
      mustDo: null,
      practice: { roles: ['veterinarian'] },
    })
    const { patientId } = await registerPatient(practice, computer)
    const written = await migrator.query(
      `select actor_id from ${ident(practice.schema)}.audit_event where row_id = $1 and action = 'insert'`,
      [patientId],
    )
    expect(written.rows).toEqual([{ actor_id: vet.userId }])
    // The desk's own session elsewhere is as it was.
    expect((await me(desk)).id).toBe(desk.userId)
  })

  it('nobody is a manager after a PIN, the manager whose session it is neither; signing in again is what makes them one (ADR 0008, ADR 0019)', async () => {
    const theirs = director
    expect((await me(theirs)).practice.roles).toEqual(['manager', 'veterinarian'])
    expect((await practice.request(theirs, '/staff')).status).toBe(200)

    await lock(theirs)
    expect((await open(theirs, director.userId, '906142')).status).toBe(204)

    expect((await me(theirs)).practice.roles).toEqual(['veterinarian'])
    expect((await practice.request(theirs, '/staff')).status).toBe(403)
    // Nor can they set another authenticator app up from here.
    const setUp = await call('/api/me/two-factor', {
      method: 'POST',
      body: { password: TEST_PASSWORD },
      cookie: theirs.cookie,
    })
    expect(setUp.status).toBe(409)
  })

  it('refuses a wrong PIN, a person of another practice and one without a PIN alike, and locks a PIN for 15 minutes after five wrong ones, on every computer', async () => {
    const stranger = await other.addStaff('dr.far', ['veterinarian'])
    await setPin(stranger, '2580')
    const computer = await computerOf(desk)
    await lock(computer)

    for (const [who, pin] of [
      [stranger.userId, '2580'],
      [practice.manager.userId, '2580'],
    ] as const) {
      expect(await refusal(await open(computer, who, pin))).toMatchObject({ status: 403, title: 'Wrong PIN' })
    }
    for (let tries = 0; tries < 5; tries += 1) expect((await open(computer, vet.userId, '0000')).status).toBe(403)
    expect(await refusal(await open(computer, vet.userId, '4071'))).toMatchObject({ status: 429, title: 'PIN locked' })
    const elsewhere = await computerOf(desk)
    expect((await open(elsewhere, vet.userId, '4071')).status).toBe(429)
    // Neither their password nor a colleague's PIN is touched by it.
    expect((await signIn(practice.slug, 'dr.leyla', TEST_PASSWORD)).status).toBe(204)
    expect((await open(computer, desk.userId, '2580')).status).toBe(204)
    // A new PIN, set with the password, starts afresh.
    await setPin(vet, '4072')
    expect((await open(computer, vet.userId, '4072')).status).toBe(204)
  })

  it('refused sign ins never count against a PIN, whatever is typed for a username', async () => {
    for (let tries = 0; tries < 6; tries += 1) {
      const body = { username: `PIN:${desk.userId}`, password: 'a guess' }
      expect((await call('/api/auth/sign-in/username', { method: 'POST', body })).status).toBe(401)
    }
    const computer = await computerOf(desk)
    await lock(computer)
    expect((await open(computer, desk.userId, '2580')).status).toBe(204)
  })

  it('after a person removes their PIN, with their password, nobody opens a computer with it', async () => {
    const leaving = await practice.addStaff('dr.leaving', ['veterinarian'])
    await setPin(leaving, '4071')
    const remove = (password: string) =>
      call('/api/me/pin/remove', { method: 'POST', body: { password }, cookie: leaving.cookie })
    expect((await remove('not my password')).status).toBe(403)
    expect(await me(leaving)).toMatchObject({ hasPin: true })
    expect((await remove(TEST_PASSWORD)).status).toBe(204)
    expect(await me(leaving)).toMatchObject({ hasPin: false })
    const computer = await computerOf(desk)
    expect((await open(computer, leaving.userId, '4071')).status).toBe(403)
  })
})
