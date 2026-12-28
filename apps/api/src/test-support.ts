import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { LOCATION_HEADER, type RenderRequest, type StaffRole } from '@vetora/contracts'
import { eq } from 'drizzle-orm'
import { app } from './app.js'
import { addStaff } from './modules/identity-access/index.js'
import { receiveStock } from './modules/inventory/index.js'
import { session } from './platform/db/control-schema.js'
import { db } from './platform/db/index.js'
import {
  connectTestClient,
  escapeIdentifier,
  provisionTestPractice,
  TEST_PASSWORD,
  type TestDatabaseUrls,
  type TestPractice,
} from './platform/db/test-support.js'
import { uuidv7 } from './platform/ids.js'

/**
 * The helpers of the tests beside the entry points (spec #18, Testing Decisions: seam 2, and the rehearsal): the real
 * Hono app through `app.request` against vetora_test (vitest.config.ts points the app's pool there), on a practice
 * provisioned through the provisioning code with logins from the staff service, the session cookie carried from one
 * request to the next as a browser would; and the shipped commands run as subprocesses. Every later ticket's API walk
 * starts from `provisionApiPractice()`. The database pieces are src/platform/db/test-support.ts. Left out of dist/ by
 * tsconfig.build.json.
 */

/** The origin the app is configured with under Vitest (vitest.config.ts): what a browser on it sends as Origin. */
export const testOrigin = (): string => process.env.PUBLIC_ORIGIN ?? 'http://localhost:5173'

export type CallOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  /** Sent as JSON. */
  body?: unknown
  /** The `name=value` pair of a session cookie. */
  cookie?: string
  /** The client's address, as kamal-proxy writes it into `x-forwarded-for`; without, Better Auth counts 127.0.0.1. */
  ip?: string
  /** Further request headers, such as a practice route's location header. */
  headers?: Record<string, string>
}

/** A request to the app as the web app sends it: same origin, JSON, the session cookie when given. */
export async function call(path: string, { method = 'GET', body, cookie, ip, headers: extra }: CallOptions = {}) {
  const headers: Record<string, string> = { origin: testOrigin(), ...extra }
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (cookie) headers.cookie = cookie
  if (ip) headers['x-forwarded-for'] = ip
  return app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
}

/**
 * What a refused request answers, minus the parts that differ per request (its id): the status, the problem's type and
 * title, the content type, and the cookies it sets. An empty body (a 204 where a refusal was expected) reads as none.
 */
export async function refusal(response: Response) {
  const text = await response.text()
  const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>
  return {
    status: response.status,
    type: body.type,
    title: body.title,
    contentType: response.headers.get('content-type'),
    cookies: response.headers.getSetCookie(),
  }
}

export type PracticeCallOptions = Omit<CallOptions, 'cookie'> & {
  /** The location header: the practice's default location unless given; null sends none. */
  location?: string | null
  /** The practice id in the path: this practice's unless given. */
  practiceId?: string
}

/** The session cookie a response sets, as the `name=value` pair a browser sends back; throws when there is none. */
export function sessionCookie(response: Response): string {
  const line = response.headers.getSetCookie().find((cookie) => cookie.split('=')[0]?.endsWith('session_token'))
  const pair = line?.split(';')[0]
  if (!pair) throw new Error(`no session cookie on a ${response.status} response`)
  return pair
}

/** Sign in as the sign in page does, joining the clinic code and the username; from `ip` when given. */
export function signIn(
  practiceCode: string,
  handle: string,
  password: string,
  { ip }: Pick<CallOptions, 'ip'> = {},
): Promise<Response> {
  return call('/api/auth/sign-in/username', {
    method: 'POST',
    body: { username: `${handle}@${practiceCode}`, password },
    ip,
  })
}

/** A signed in login of a test practice. */
export type Login = { userId: string; handle: string; password: string; cookie: string }

/** Sign a login in and keep its cookie; throws when the sign in is refused. */
export async function signedIn(practiceCode: string, handle: string, password: string, userId: string): Promise<Login> {
  const response = await signIn(practiceCode, handle, password)
  if (response.status !== 204) throw new Error(`${handle} could not sign in: ${response.status}`)
  return { userId, handle, password, cookie: sessionCookie(response) }
}

/**
 * Let a manager's sessions count as signed in to with a code, as they do once an authenticator app is set up (ADR 0019),
 * for the tests that need a manager and not the code; `http/own-login.test.ts` walks through the real one.
 */
export async function asIfWithCode(manager: Login): Promise<Login> {
  await db().update(session).set({ twoFactor: true }).where(eq(session.userId, manager.userId))
  return manager
}

/** The cookie a sign in waits for its code with, as a browser sends it back. */
export const waitingCookie = (response: Response) =>
  response.headers
    .getSetCookie()
    .filter((cookie) => !/=;|Max-Age=0/i.test(cookie))
    .map((cookie) => cookie.split(';')[0])
    .join('; ')

/** The six digits an authenticator app shows for a key, now or `steps` half minutes from now (RFC 6238). */
export function codeOf(key: string, steps = 0): string {
  const bits = [...key.replace(/=+$/, '')]
    .map((letter) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0'))
    .join('')
  const secret = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + steps))
  const hash = createHmac('sha1', secret).update(counter).digest()
  const offset = (hash.at(-1) ?? 0) & 15
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

export type ApiPractice = TestPractice & {
  /** The manager provisioning created, signed in. */
  manager: Login
  /** The default location provisioning seeded, as `/api/me` names it. */
  locationId: string
  /** Add a staff member through the staff service, as `add-staff` does, and sign them in. */
  addStaff: (handle: string, roles: StaffRole[], options?: { name?: string }) => Promise<Login>
  /**
   * A request to one of the practice's routes, `/api/p/<practice id><path>`, as the web app sends it: as `login` (none
   * sends no cookie), with the location header (spec 0001, "Tenancy": Request context).
   */
  request: (login: Login | undefined, path: string, options?: PracticeCallOptions) => Promise<Response>
}

/** A practice for the API seam: provisioned with its manager signed in, and the staff service at hand. */
export async function provisionApiPractice(
  urls: TestDatabaseUrls,
  options: Parameters<typeof provisionTestPractice>[1] = {},
): Promise<ApiPractice> {
  const practice = await provisionTestPractice(urls, options)
  const manager = await asIfWithCode(
    await signedIn(practice.slug, practice.managerHandle, TEST_PASSWORD, practice.managerId),
  )
  const me = (await (await call('/api/me', { cookie: manager.cookie })).json()) as { locations: { id: string }[] }
  const locationId = me.locations[0]?.id
  if (!locationId) throw new Error(`${practice.slug} has no location`)
  return {
    ...practice,
    manager,
    locationId,
    request: (login, path, { location = locationId, practiceId = practice.practiceId, headers, ...rest } = {}) =>
      call(`/api/p/${practiceId}${path}`, {
        ...rest,
        cookie: login?.cookie,
        headers: { ...headers, ...(location === null ? {} : { [LOCATION_HEADER]: location }) },
      }),
    addStaff: async (handle, roles, { name = `Staff ${handle}` } = {}) => {
      const outcome = await addStaff({
        migratorUrl: urls.migrator,
        input: { practiceCode: practice.slug, handle, name, roles },
        password: async () => TEST_PASSWORD,
      })
      if (outcome.status !== 'in-place') throw new Error(`${handle} was not added: ${outcome.status}`)
      const added = await signedIn(practice.slug, handle, TEST_PASSWORD, outcome.userId)
      return roles.includes('manager') ? asIfWithCode(added) : added
    },
  }
}

/** The day `days` from today where the test practices are, `YYYY-MM-DD`. */
export const dateInBaku = (days: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baku' }).format(new Date(Date.now() + days * 86_400_000))

export type Received = {
  product: string
  expiresIn: number
  quantity: number
  /** Its place by name, once the practice has more than the Store. */
  stockLocation?: string
}

/** A lot of a product received into the practice's Store by its manager, expiring in 30 days with 100 on hand unless told otherwise. */
export async function receiveLot(
  urls: TestDatabaseUrls,
  practice: ApiPractice,
  { product, expiresIn = 30, quantity = 100, stockLocation }: Partial<Received> & Pick<Received, 'product'>,
) {
  const lotNumber = uuidv7()
  const expiryOn = dateInBaku(expiresIn)
  const outcome = await receiveStock({
    migratorUrl: urls.migrator,
    practiceCode: practice.slug,
    receivedBy: practice.managerHandle,
    delivery: {
      documentNumber: lotNumber,
      supplier: 'Vetfarm',
      stockLocation,
      lines: [{ product, lotNumber, expiryOn, quantity, costTotalMinor: null, currency: 'AZN' as const }],
    },
  })
  if (outcome.status !== 'received') throw new Error(`receive-stock answered ${outcome.status}`)
  const migrator = await connectTestClient(urls.migrator, 'receiveLot')
  try {
    const lot = await migrator.query<{ id: string }>(
      `select id from ${escapeIdentifier(practice.schema)}.lot where lot_number = $1`,
      [lotNumber],
    )
    return { id: lot.rows[0]?.id as string, number: lotNumber, expiryOn }
  } finally {
    await migrator.end()
  }
}

/** A new client, with a phone of their own, and their new patient, as New visit sends them; the ids beside it. */
function newRegistration(speciesId: string) {
  const ids = { clientId: uuidv7(), patientId: uuidv7() }
  const body = {
    client: {
      type: 'new',
      id: ids.clientId,
      firstName: 'Aysel',
      lastName: 'Məmmədova',
      phone: `+994 50 ${Math.floor(1_000_000 + Math.random() * 8_999_999)}`,
      preferredLanguage: 'az',
    },
    patient: {
      type: 'new',
      id: ids.patientId,
      name: 'Şəkər',
      speciesId,
      sex: 'female',
      birthDateIsEstimate: false,
      isNeutered: true,
    },
  }
  return { ids, body }
}

/** A visit of a new client and patient, started through the API; the ids. */
export async function startVisit(practice: ApiPractice, vet: Login, speciesId: string) {
  const { ids, body } = newRegistration(speciesId)
  const visit = { id: uuidv7(), ...ids }
  const started = await practice.request(vet, `/visits/${visit.id}`, { method: 'PUT', body })
  if (started.status !== 200) throw new Error(`start visit answered ${started.status}`)
  return visit
}

/** A new client and their dog, registered through the API; the ids. */
export async function registerPatient(practice: ApiPractice, login: Login) {
  const { species } = (await (await practice.request(login, '/species')).json()) as {
    species: { id: string; code: string }[]
  }
  const { ids, body } = newRegistration(species.find(({ code }) => code === 'dog')?.id as string)
  const registered = await practice.request(login, '/registrations', { method: 'PUT', body })
  if (registered.status !== 200) throw new Error(`registration answered ${registered.status}`)
  return ids
}

/** apps/api: the commands run here, so `--import=tsx` resolves from this workspace and `src/<command>.ts` is relative. */
const API_DIR = fileURLToPath(new URL('..', import.meta.url))

export type CommandRun = {
  code: number | null
  stdout: string
  stderr: string
  /** The JSON log lines the command wrote (pino, on stdout), parsed. */
  lines: Record<string, unknown>[]
}

/** The shipped commands, as `kamal app exec` runs them (`node apps/api/dist/<command>.js` in the image). */
export type Command =
  | 'migrate'
  | 'backup'
  | 'restore'
  | 'key-events'
  | 'provision-practice'
  | 'add-staff'
  | 'report-test-error'
  | 'reset-password'
  | 'unlock-login'
  | 'reset-two-factor'
  | 'load-services'
  | 'load-products'
  | 'receive-stock'

/**
 * One command as a subprocess, in an environment of its own: the variables given and PATH, never this process's
 * database URLs, which point at vetora. `stdin` is written to its standard input, which is not a terminal, so a
 * password prompt reads its first line (src/platform/prompt.ts). One that never ends by itself is told to, as a deploy
 * does it, once `until` holds.
 */
export function runCommand(
  command: Command,
  args: string[],
  env: Record<string, string>,
  stdin?: string,
  until?: () => boolean,
): Promise<CommandRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import=tsx', `src/${command}.ts`, ...args], {
      cwd: API_DIR,
      env: { PATH: process.env.PATH ?? '', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const watch = until && setInterval(() => until() && child.kill('SIGTERM'), 100)
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (code) => {
      clearInterval(watch)
      const lines = stdout
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as Record<string, unknown>)
      resolve({ code, stdout, stderr, lines })
    })
    child.stdin.end(stdin ?? '')
  })
}

/** Run `work` on a file holding `content`, as JSON unless it is a string, in a folder removed afterwards. */
export async function withJsonFile<T>(content: unknown, work: (file: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), 'vetora-command-'))
  try {
    const file = join(folder, 'input.json')
    await writeFile(file, typeof content === 'string' ? content : JSON.stringify(content))
    return await work(file)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/**
 * The environment a command needs against vetora_test: the migrator's URL, and the API's own configuration, which the
 * commands that make logins read for Better Auth (the app's pool on vetora_test, as under Vitest).
 */
export function commandEnv(urls: TestDatabaseUrls, logLevel: 'info' | 'silent' = 'info'): Record<string, string> {
  return {
    DATABASE_URL_MIGRATOR: urls.migrator,
    DATABASE_URL_POOLED: urls.app,
    DATABASE_URL_DIRECT: urls.app,
    PUBLIC_ORIGIN: testOrigin(),
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? '',
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('S3_'))),
    RENDERER_URL: process.env.RENDERER_URL ?? '',
    LOG_LEVEL: logLevel,
  }
}

/**
 * An object storage of a test file's own, listening where the configuration says (vitest.config.ts): what was stored,
 * by path (`/<bucket>/<key>`), with the headers it came with; and `down`, which makes it refuse, all of it or the bucket
 * or the path named, as a storage that has failed does.
 */
export async function startStorage() {
  const stored = new Map<string, { bytes: Buffer; type?: string; copyOf?: string; sha256?: string; signed: boolean }>()
  const storage = {
    stored,
    down: false as boolean | string,
    puts: 0,
    close: () => new Promise((done) => server.close(done)),
  }
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://storage')
    if (storage.down === true || pathname === storage.down || pathname.split('/')[1] === storage.down)
      return response.writeHead(503).end()
    if (request.method === 'PUT') {
      storage.puts += 1
      stored.set(pathname, {
        bytes: Buffer.concat(chunks),
        type: request.headers['content-type'],
        copyOf: request.headers['x-amz-meta-type'] as string | undefined,
        sha256: request.headers['x-amz-content-sha256'] as string,
        signed: request.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ') ?? false,
      })
      return response.writeHead(200).end()
    }
    if (searchParams.has('list-type')) return response.writeHead(200).end(listing(pathname, searchParams))
    const found = stored.get(pathname)
    if (!found) return response.writeHead(404).end()
    const headers = { 'content-type': found.type ?? '', ...(found.copyOf ? { 'x-amz-meta-type': found.copyOf } : {}) }
    return response.writeHead(200, headers).end(found.bytes)
  })
  /** The keys of a bucket under a prefix, two at a time, so that whoever lists them has to ask on. */
  function listing(bucket: string, asked: URLSearchParams): string {
    const under = `${bucket}${asked.get('prefix') ?? ''}`
    const all = [...stored.keys()].filter((path) => path.startsWith(under)).sort()
    const start = Number(asked.get('continuation-token') ?? 0)
    const keys = all
      .slice(start, start + 2)
      .map((path) => `<Contents><Key>${path.slice(bucket.length)}</Key></Contents>`)
    const next = start + 2 < all.length ? `<NextContinuationToken>${start + 2}</NextContinuationToken>` : ''
    return `<ListBucketResult>${keys.join('')}${next}</ListBucketResult>`
  }
  await new Promise<void>((done) => server.listen(Number(new URL(process.env.S3_ENDPOINT ?? '').port), done))
  return storage
}

/**
 * A renderer of a test file's own (ADR 0018), listening where the configuration says: what it was asked to print, and
 * `answer`, the status it gives; anything but 200 is a renderer that failed. Its PDF is the request's own words.
 */
export async function startRenderer() {
  const asked: RenderRequest[] = []
  const renderer = { asked, answer: 200, close: () => new Promise((done) => server.close(done)) }
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    if (renderer.answer !== 200) return response.writeHead(renderer.answer).end()
    asked.push(JSON.parse(Buffer.concat(chunks).toString()) as RenderRequest)
    return response.writeHead(200, { 'content-type': 'application/pdf' }).end(`%PDF-1.7 ${Buffer.concat(chunks)}`)
  })
  await new Promise<void>((done) => server.listen(Number(new URL(process.env.RENDERER_URL ?? '').port), done))
  return renderer
}

/**
 * A receiver of error reports in Sentry's place, on a port of its own: `dsn` is its address, `sent` everything that
 * arrived as text, `items()` those of one type among it, and `refuse()` changes the status it gives.
 */
export async function startReceiver() {
  const received = {
    dsn: '',
    sent: [] as string[],
    answer: 200,
    close: () => new Promise((done) => server.close(done)),
  }
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks)
    received.sent.push((request.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString())
    response.writeHead(received.answer, { 'content-type': 'application/json' }).end('{}')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  received.dsn = `http://key@127.0.0.1:${(server.address() as AddressInfo).port}/1`
  return {
    ...received,
    refuse: (status: number) => {
      received.answer = status
    },
    /** The items of one type among what arrived: `event`, `check_in`. */
    items: (type: string) =>
      received.sent.flatMap((envelope) => {
        const lines = envelope.split('\n').map((line) => (line ? (JSON.parse(line) as Record<string, unknown>) : {}))
        return lines.flatMap((line, at) => (at > 0 && line.type === type ? [lines[at + 1] ?? {}] : []))
      }),
  }
}
