import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { app } from '../app.js'
import { call, runCommand, startReceiver } from '../test-support.js'
import { reportsSent, startReporting } from './reports.js'

/** A person, put together here: a report quotes the lines of code around each step, and these would name them. */
const person = {
  name: ['Ley', 'la'].join(''),
  phone: ['99450', '1234567'].join(''),
  address: [203, 0, 113, 9].join('.'),
}
const session = ['kept', 'secret'].join('-')

/** What leaves for Sentry (#118): the reports of the real app, read whole by a receiver in its place. */
describe('error reports', () => {
  let receiver: Awaited<ReturnType<typeof startReceiver>>
  beforeAll(async () => {
    receiver = await startReceiver()
    startReporting({ SENTRY_DSN_API: receiver.dsn, APP_ENV: 'staging', KAMAL_VERSION: 'abc123' })
    app.post('/api/test/broken', async (c) => {
      const { name } = await c.req.json<{ name: string }>()
      console.log(name)
      throw Object.assign(new Error(`invalid input syntax for type date: "${name}"`), {
        code: '22007',
        detail: `the value was ${name}`,
      })
    })
  })
  beforeEach(() => {
    receiver.sent.length = 0
  })
  afterAll(() => receiver.close())

  /** A request over the network, as in production: Sentry reads what it can of it from the server itself. */
  async function overTheNetwork(path: string, init: RequestInit) {
    const server = serve({ fetch: app.fetch, port: 0 })
    try {
      return await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, init)
    } finally {
      server.close()
    }
  }

  it('sends one report of an unhandled error, with the request it was and no person in it', async () => {
    const answer = await overTheNetwork(`/api/test/broken?phone=${person.phone}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: session, 'x-forwarded-for': person.address },
      body: JSON.stringify({ name: person.name }),
    })
    expect(answer.status).toBe(500)
    await reportsSent()

    const events = receiver.items('event')
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      environment: 'staging',
      release: 'abc123',
      exception: { values: [{ value: 'invalid input syntax for type date' }] },
      extra: { message: 'unhandled error', requestId: answer.headers.get('x-request-id') },
    })
    for (const secret of [person.name, person.phone, person.address, session, '?phone']) {
      expect(receiver.sent.join('\n')).not.toContain(secret)
    }
  })

  it('sends nothing for what is refused or not there', async () => {
    expect((await app.request('/api/nowhere')).status).toBe(404)
    expect((await app.request('/api/me')).status).toBe(401)
    expect((await call('/api/auth/sign-in/username', { method: 'POST', body: {} })).status).toBe(400)
    await reportsSent()
    expect(receiver.items('event')).toEqual([])
  })

  describe('report-test-error', () => {
    it('sends one report and says that it was taken', async () => {
      const run = await runCommand('report-test-error', [], { SENTRY_DSN_API: receiver.dsn })
      expect(run.code).toBe(0)
      expect(receiver.items('event')).toHaveLength(1)
    })

    it('fails when there is nowhere to send it, when it is refused, and when nobody answers', async () => {
      expect(await runCommand('report-test-error', [], {})).toMatchObject({ code: 1 })
      receiver.refuse(403)
      const refused = await runCommand('report-test-error', [], { SENTRY_DSN_API: receiver.dsn })
      expect(refused).toMatchObject({ code: 1, lines: [{ status: 403, msg: 'Sentry refused the report' }] })
      const silent = await runCommand('report-test-error', [], { SENTRY_DSN_API: 'http://key@127.0.0.1:1/1' })
      expect(silent).toMatchObject({ code: 1, lines: [{ msg: 'Sentry did not answer' }] })
    }, 30_000)

    it('ends when Sentry takes the report and never answers', async () => {
      const mute = createServer(() => undefined).listen(0, '127.0.0.1')
      onTestFinished(() => {
        mute.closeAllConnections()
        mute.close()
      })
      await once(mute, 'listening')
      const { port } = mute.address() as AddressInfo
      const run = await runCommand('report-test-error', [], { SENTRY_DSN_API: `http://key@127.0.0.1:${port}/1` })
      expect(run).toMatchObject({ code: 1, lines: [{ msg: 'Sentry did not answer' }] })
    }, 20_000)
  })
})
