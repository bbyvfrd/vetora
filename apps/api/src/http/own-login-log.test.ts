import type { TemporaryPassword, TwoFactorSetup } from '@vetora/contracts'
import { pino } from 'pino'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { migrate } from '../platform/db/migrator.js'
import {
  databaseTestsEnabled,
  resetTestDatabase,
  TEST_PASSWORD,
  type TestDatabaseUrls,
  testDatabaseUrls,
} from '../platform/db/test-support.js'
import { uuidv7 } from '../platform/ids.js'
import { log } from '../platform/log.js'
import { type ApiPractice, call, codeOf, provisionApiPractice, signIn, waitingCookie } from '../test-support.js'

// The tests' own setting is silence, and the log reads its level as it loads.
vi.hoisted(() => {
  process.env.LOG_LEVEL = 'debug'
})

describe.skipIf(!databaseTestsEnabled())(
  'what the log says of a login (#101 to #103; rule: no secret in a log)',
  () => {
    const lines: string[] = []
    let urls: TestDatabaseUrls
    let practice: ApiPractice

    beforeAll(async () => {
      const stream = (log as unknown as Record<symbol, { write: (line: string) => boolean }>)[pino.symbols.streamSym]
      if (!stream) throw new Error('the log has no stream')
      vi.spyOn(stream, 'write').mockImplementation((line) => lines.push(line) > 0)
      urls = testDatabaseUrls()
      await resetTestDatabase(urls)
      await migrate({ url: urls.migrator })
      practice = await provisionApiPractice(urls)
    }, 30_000)

    afterAll(async () => {
      await practice?.drop()
      vi.restoreAllMocks()
    })

    it('names the login by its id: no password, key, code or PIN, and no username', async () => {
      const boss = await practice.addStaff('dr.logged', ['manager', 'veterinarian'])
      const own = (path: string, method: 'PUT' | 'POST', body: object) =>
        call(path, { method, body, cookie: boss.cookie })
      const setUp = await own('/api/me/two-factor', 'POST', { password: TEST_PASSWORD })
      const { key, recoveryCodes } = (await setUp.json()) as TwoFactorSetup
      await own('/api/me/two-factor/confirm', 'POST', { code: codeOf(key) })
      const asked = await signIn(practice.slug, 'dr.logged', TEST_PASSWORD)
      const [recovery = ''] = recoveryCodes
      const cookie = waitingCookie(asked)
      await call('/api/auth/sign-in/code', { method: 'POST', body: { code: 'zzzzz-zzzzz' }, cookie })
      await call('/api/auth/sign-in/code', { method: 'POST', body: { code: recovery }, cookie })
      await own('/api/me/pin', 'PUT', { password: TEST_PASSWORD, pin: '739146' })
      const chosen = 'another one of mine'
      await own('/api/me/password', 'PUT', { current: TEST_PASSWORD, password: chosen })
      const added = await practice.request(practice.manager, `/staff/${uuidv7()}`, {
        method: 'PUT',
        body: { handle: 'nurse.logged', displayName: 'Sevda Logged', roles: ['assistant'] },
      })
      const { password } = (await added.json()) as TemporaryPassword
      for (let tries = 0; tries < 5; tries += 1) {
        await own('/api/lock/open', 'POST', { personId: boss.userId, pin: '826451' })
      }

      const said = lines.join('')
      expect(said).toContain('authenticator app set up')
      expect(said).toContain('PIN locked for 15 minutes')
      const secrets = [TEST_PASSWORD, chosen, password, key, ...recoveryCodes, 'zzzzz', '739146', '826451']
      for (const kept of [...secrets, 'dr.logged', 'nurse.logged', 'Sevda']) expect(said).not.toContain(kept)
    })
  },
)
