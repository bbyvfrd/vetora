import { type Me, permissions, type TwoFactorSetup } from '@vetora/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from '../platform/db/migrator.js'
import {
  connectTestClient,
  databaseTestsEnabled,
  resetTestDatabase,
  TEST_PASSWORD,
  type TestClient,
  type TestDatabaseUrls,
  testDatabaseUrls,
} from '../platform/db/test-support.js'
import {
  type ApiPractice,
  call,
  codeOf,
  commandEnv,
  type Login,
  provisionApiPractice,
  refusal,
  runCommand,
  sessionCookie,
  signedIn,
  signIn,
  waitingCookie as waiting,
} from '../test-support.js'

/** One route of each action only a manager may take: a new one of the matrix needs its line here. */
const MANAGER_ONLY: Record<string, (practice: ApiPractice) => [method: 'GET' | 'PUT', path: string, body?: object]> = {
  setUpSchedule: ({ locationId }) => ['PUT', `/schedule/rooms/${locationId}`, { name: '9', active: true }],
  keepStaff: () => ['GET', '/staff'],
  keepClinicDetails: () => ['GET', '/settings'],
  keepPriceList: () => ['GET', '/price-list/services'],
  readDashboard: () => ['GET', '/dashboard?from=2026-12-01&to=2026-12-01'],
  importRecords: () => ['GET', '/imports'],
}

describe.skipIf(!databaseTestsEnabled())("a person's own login (#101; ADR 0019, seam 2)", () => {
  let urls: TestDatabaseUrls
  let migrator: TestClient
  let practice: ApiPractice

  beforeAll(async () => {
    urls = testDatabaseUrls()
    await resetTestDatabase(urls)
    await migrate({ url: urls.migrator })
    migrator = await connectTestClient(urls.migrator, 'own-login.test')
    practice = await provisionApiPractice(urls)
  }, 30_000)

  afterAll(async () => {
    await practice?.drop()
    await migrator?.end()
  })

  const me = async (cookie: string) => (await (await call('/api/me', { cookie })).json()) as Me
  const giveCode = (cookie: string, code: string) =>
    call('/api/auth/sign-in/code', { method: 'POST', body: { code }, cookie })
  const startSetUp = (cookie: string, password = TEST_PASSWORD) =>
    call('/api/me/two-factor', { method: 'POST', body: { password }, cookie })

  /** A colleague added as `add-staff` does, signed in with the password alone. */
  async function added(handle: string, roles: Parameters<ApiPractice['addStaff']>[1]): Promise<Login> {
    const { userId } = await practice.addStaff(handle, roles)
    return signedIn(practice.slug, handle, TEST_PASSWORD, userId)
  }

  /** A manager with an authenticator app: its key, the recovery codes, and the session the set up made. */
  async function withApp(handle: string) {
    const manager = await added(handle, ['manager', 'veterinarian'])
    const setUp = (await (await startSetUp(manager.cookie)).json()) as TwoFactorSetup
    const confirmed = await call('/api/me/two-factor/confirm', {
      method: 'POST',
      body: { code: codeOf(setUp.key) },
      cookie: manager.cookie,
    })
    expect(confirmed.status).toBe(204)
    return { ...manager, ...setUp }
  }

  it('a manager signed in with the password alone has no manager role: they are asked to set the code up, and every action only a manager may take answers 403 (ADR 0008; story 1)', async () => {
    const vetToo = await added('dr.first', ['manager', 'veterinarian'])
    const only = await added('boss', ['manager'])

    expect(await me(vetToo.cookie)).toMatchObject({
      mustDo: 'setUpTwoFactor',
      twoFactor: false,
      practice: { roles: ['veterinarian'] },
    })
    expect(await me(only.cookie)).toMatchObject({ mustDo: 'setUpTwoFactor', practice: { roles: [] } })
    const managers = Object.entries(permissions).filter(([, roles]) => roles.join() === 'manager')
    expect(managers.map(([action]) => action).sort()).toEqual(Object.keys(MANAGER_ONLY).sort())
    // The same after a PIN, the person's own.
    const afterPin = await withApp('dr.pinned')
    const pin = { password: TEST_PASSWORD, pin: '4071' }
    expect((await call('/api/me/pin', { method: 'PUT', body: pin, cookie: afterPin.cookie })).status).toBe(204)
    const unlock = { personId: afterPin.userId, pin: '4071' }
    expect((await call('/api/lock/open', { method: 'POST', body: unlock, cookie: afterPin.cookie })).status).toBe(204)
    for (const [action, routeOf] of Object.entries(MANAGER_ONLY)) {
      const [method, path, body] = routeOf(practice)
      const ask = async (login: Login) => (await practice.request(login, path, { method, body })).status
      for (const login of [vetToo, only, afterPin]) expect(await ask(login), action).toBe(403)
      // It is the code that is missing, not the route.
      expect(await ask(practice.manager), action).not.toBe(403)
    }
    // Their other role stands without the code.
    expect((await practice.request(vetToo, '/species')).status).toBe(200)
    expect((await practice.request(only, '/species')).status).toBe(403)
  })

  it('sets an authenticator app up with the password and its first code, and signs in with the password and then a code; the manager role counts in both sessions (story 1)', async () => {
    const manager = await added('dr.set', ['manager'])
    const elsewhere = await signedIn(practice.slug, 'dr.set', TEST_PASSWORD, manager.userId)

    const started = await startSetUp(manager.cookie)
    expect(started.status).toBe(200)
    const { uri, key, recoveryCodes } = (await started.json()) as TwoFactorSetup
    expect(new URL(uri).searchParams.get('secret')).toBe(key)
    expect(decodeURIComponent(new URL(uri).pathname)).toBe(`/vetora:dr.set@${practice.slug}`)
    expect(uri).not.toContain('staff.invalid')
    expect(new Set(recoveryCodes).size).toBe(10)
    // Nothing is on until a code of it was given.
    expect(await me(manager.cookie)).toMatchObject({ mustDo: 'setUpTwoFactor', twoFactor: false })
    const wrong = await call('/api/me/two-factor/confirm', {
      method: 'POST',
      body: { code: '000000' },
      cookie: manager.cookie,
    })
    expect(await refusal(wrong)).toMatchObject({ status: 400, title: 'Wrong code' })

    const confirmed = await call('/api/me/two-factor/confirm', {
      method: 'POST',
      body: { code: codeOf(key) },
      cookie: manager.cookie,
    })
    expect(confirmed.status).toBe(204)
    expect(await me(manager.cookie)).toMatchObject({
      mustDo: null,
      twoFactor: true,
      practice: { roles: ['manager'] },
    })
    // The sessions the password alone made are over.
    expect((await call('/api/me', { cookie: elsewhere.cookie })).status).toBe(401)

    const asked = await signIn(practice.slug, 'dr.set', TEST_PASSWORD)
    expect(asked.status).toBe(202)
    expect(await asked.text()).toBe('')
    expect((await call('/api/me', { cookie: waiting(asked) })).status).toBe(401)
    expect(await refusal(await giveCode(waiting(asked), '000000'))).toMatchObject({ status: 401, title: 'Wrong code' })
    const given = await giveCode(waiting(asked), codeOf(key))
    expect(given.status).toBe(204)
    expect(await given.text()).toBe('')
    expect((await practice.request({ ...manager, cookie: sessionCookie(given) }, '/staff')).status).toBe(200)
    // The sign in was finished once and is no use again.
    expect(await refusal(await giveCode(waiting(asked), codeOf(key)))).toMatchObject({ title: 'Sign in again' })
  })

  it('takes a recovery code in place of the app, once, typed with capitals and spaces around it (story 2)', async () => {
    const manager = await withApp('dr.lost')
    const [first = ''] = manager.recoveryCodes

    const asked = await signIn(practice.slug, 'dr.lost', TEST_PASSWORD)
    const given = await giveCode(waiting(asked), ` ${first.toUpperCase()} `)
    expect(given.status).toBe(204)
    expect((await me(sessionCookie(given))).practice.roles).toContain('manager')

    const again = await signIn(practice.slug, 'dr.lost', TEST_PASSWORD)
    expect((await giveCode(waiting(again), first)).status).toBe(401)
  })

  it('a session another person left on the computer does not finish the sign in, nor gain anything by it', async () => {
    const manager = await withApp('dr.shared')
    const desk = await added('desk.shared', ['receptionist'])

    const asked = await signIn(practice.slug, 'dr.shared', TEST_PASSWORD)
    const given = await giveCode(`${desk.cookie}; ${waiting(asked)}`, codeOf(manager.key))

    expect(given.status).toBe(204)
    expect((await me(sessionCookie(given))).id).toBe(manager.userId)
    expect((await me(desk.cookie)).practice.roles).toEqual(['receptionist'])
  })

  it('ends the sign in after five wrong codes and locks the codes of the login after ten in a row, in any sign in', async () => {
    const manager = await withApp('dr.guess')
    const wrongFive = async () => {
      const asked = await signIn(practice.slug, 'dr.guess', TEST_PASSWORD)
      const answers = []
      for (let tries = 0; tries < 6; tries += 1) answers.push(await refusal(await giveCode(waiting(asked), '000000')))
      return answers
    }

    const first = await wrongFive()
    expect(first.slice(0, 5).map(({ title }) => title)).toEqual(Array(5).fill('Wrong code'))
    expect(first[5]).toMatchObject({ status: 401, title: 'Sign in again' })
    await wrongFive()
    const locked = await signIn(practice.slug, 'dr.guess', TEST_PASSWORD)
    expect(await refusal(await giveCode(waiting(locked), codeOf(manager.key)))).toMatchObject({
      status: 429,
      title: 'Too many codes',
    })
  })

  it('a new phone takes the place of the old one with its first code: until then the old one signs in, and a set up nobody finished changes nothing (story 2)', async () => {
    const manager = await withApp('dr.phone')
    const confirm = (code: string) =>
      call('/api/me/two-factor/confirm', { method: 'POST', body: { code }, cookie: manager.cookie })

    expect(await refusal(await startSetUp(manager.cookie, 'not my password'))).toMatchObject({
      status: 403,
      title: 'Wrong password',
    })
    const left = (await (await startSetUp(manager.cookie)).json()) as TwoFactorSetup
    expect(await me(manager.cookie)).toMatchObject({ mustDo: null, practice: { roles: ['manager', 'veterinarian'] } })
    const meanwhile = await signIn(practice.slug, 'dr.phone', TEST_PASSWORD)
    expect((await giveCode(waiting(meanwhile), codeOf(manager.key))).status).toBe(204)

    // Started once more, only the last one counts; as often as it takes, however quickly.
    for (let tries = 0; tries < 4; tries += 1) expect((await startSetUp(manager.cookie)).status).toBe(200)
    const next = (await (await startSetUp(manager.cookie)).json()) as TwoFactorSetup
    expect(await refusal(await confirm(codeOf(left.key)))).toMatchObject({ status: 400, title: 'Wrong code' })
    expect((await confirm(codeOf(next.key))).status).toBe(204)
    expect((await me(manager.cookie)).practice.roles).toContain('manager')
    // On already: a second confirmation changes nothing and is refused.
    expect((await confirm(codeOf(next.key))).status).toBe(400)

    const asked = await signIn(practice.slug, 'dr.phone', TEST_PASSWORD)
    expect((await giveCode(waiting(asked), codeOf(manager.key))).status).toBe(401)
    expect((await giveCode(waiting(asked), manager.recoveryCodes[0] ?? '')).status).toBe(401)
    expect((await giveCode(waiting(asked), next.recoveryCodes[0] ?? '')).status).toBe(204)
    const again = await signIn(practice.slug, 'dr.phone', TEST_PASSWORD)
    expect((await giveCode(waiting(again), codeOf(next.key))).status).toBe(204)
  })

  it('reset-two-factor takes the app off a login and ends its sessions; signing in then asks for the password alone and for a new set up (ADR 0019, Recovery)', async () => {
    const manager = await withApp('dr.glass')
    const reset = (handle: string) =>
      runCommand('reset-two-factor', ['--practice', practice.slug, '--handle', handle], commandEnv(urls))

    const done = await reset('dr.glass')

    expect(done.code).toBe(0)
    expect(done.lines.at(-1)).toMatchObject({ msg: 'authenticator app removed, sessions ended' })
    expect(done.stdout + done.stderr).not.toContain('dr.glass')
    expect((await call('/api/me', { cookie: manager.cookie })).status).toBe(401)
    const signedInAgain = await signIn(practice.slug, 'dr.glass', TEST_PASSWORD)
    expect(signedInAgain.status).toBe(204)
    expect((await me(sessionCookie(signedInAgain))).mustDo).toBe('setUpTwoFactor')
    expect((await reset('nobody')).code).toBe(1)
  }, 30_000)

  it('keeps the secret and the recovery codes encrypted', async () => {
    const manager = await withApp('dr.quiet')
    const kept = await migrator.query<{ secret: string; backup_codes: string }>(
      'select secret, backup_codes from control.two_factor where user_id = $1',
      [manager.userId],
    )
    const row = JSON.stringify(kept.rows)
    expect(kept.rows).toHaveLength(1)
    for (const plain of [manager.key, ...manager.recoveryCodes]) expect(row).not.toContain(plain)
  })

  it('changes a password with the present one, ending every other session of the person (story 3)', async () => {
    const vet = await added('dr.change', ['veterinarian'])
    const other = await signedIn(practice.slug, 'dr.change', TEST_PASSWORD, vet.userId)
    const chosen = 'a password of my own'
    const change = (current: string, password: string) =>
      call('/api/me/password', { method: 'PUT', body: { current, password }, cookie: vet.cookie })

    expect(await refusal(await change('not my password', chosen))).toMatchObject({
      status: 403,
      title: 'Wrong password',
    })
    expect((await change(TEST_PASSWORD, 'short')).status).toBe(400)
    expect((await change(TEST_PASSWORD, TEST_PASSWORD)).status).toBe(400)
    expect((await change(TEST_PASSWORD, chosen)).status).toBe(204)

    expect((await call('/api/me', { cookie: vet.cookie })).status).toBe(200)
    expect((await call('/api/me', { cookie: other.cookie })).status).toBe(401)
    expect((await signIn(practice.slug, 'dr.change', TEST_PASSWORD)).status).toBe(401)
    expect((await signIn(practice.slug, 'dr.change', chosen)).status).toBe(204)
  })

  it('counts wrong passwords typed on a session with the refused sign ins of the username, so an open computer is no way to guess one', async () => {
    const vet = await added('dr.open', ['veterinarian'])
    const change = () =>
      call('/api/me/password', {
        method: 'PUT',
        body: { current: 'a guess', password: 'long enough' },
        cookie: vet.cookie,
      })

    for (let tries = 0; tries < 5; tries += 1) expect((await change()).status).toBe(403)

    expect(await refusal(await change())).toMatchObject({ status: 429, title: 'Login locked' })
    expect((await signIn(practice.slug, 'dr.open', TEST_PASSWORD)).status).toBe(429)
  })
})
