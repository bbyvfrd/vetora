import { LiveTopic } from '@vetora/contracts'
import pg from 'pg'
import { loadConfig } from './config.js'
import { reportError } from './reports.js'

/**
 * Live updates (spec 0001, "Live updates"; spec #79): one direct connection per process listens on `vetora_changes`,
 * where the tell_change() triggers of every practice schema say, as a transaction commits, which topic changed there. A
 * stream subscribes for its practice's schema and hears topics, nothing else. When the connection is lost every stream
 * is told to end: the browsers connect again, and ask for everything they show, so nothing missed meanwhile stays unseen.
 */

const CHANNEL = 'vetora_changes'

export type LiveSubscriber = {
  schemaName: string
  onTopic: (topic: LiveTopic) => void
  /** The connection behind the topics is gone, or the process is stopping. */
  onEnd: () => void
}

const subscribers = new Set<LiveSubscriber>()

/** How often the connection is asked whether it is there, and how long it has to answer: a dead one says nothing itself. */
const CHECK_MS = 25_000
const ANSWER_MS = 10_000

/** The connection every stream listens through; its value closes it. */
let listening: Promise<() => Promise<void>> | undefined

async function connect(): Promise<() => Promise<void>> {
  const client = new pg.Client({
    connectionString: loadConfig().DATABASE_URL_DIRECT,
    application_name: 'vetora-api-listen',
    keepAlive: true,
    query_timeout: ANSWER_MS,
  })
  client.on('notification', ({ payload }) => {
    const [schemaName, name] = payload?.split(' ') ?? []
    const topic = LiveTopic.safeParse(name)
    if (!topic.success) return
    for (const subscriber of subscribers) if (subscriber.schemaName === schemaName) subscriber.onTopic(topic.data)
  })
  let check: NodeJS.Timeout | undefined
  // pg reports a lost connection by an error, an end, or both; the second must not end what the next connection serves.
  let closed = false
  // One that never came about is the caller's to report, who is told of it.
  let connected = false
  const close = async () => {
    closed = true
    clearInterval(check)
    await client.end()
  }
  const onLost = (error: unknown = new Error('the connection ended')) => {
    if (closed || !connected) return
    reportError('live updates lost their connection', error)
    endAll()
    close().catch(() => undefined)
  }
  client.on('error', onLost)
  client.on('end', () => onLost())
  await client.connect()
  connected = true
  await client.query(`listen ${CHANNEL}`)
  check = setInterval(() => void client.query('select 1').catch(onLost), CHECK_MS)
  check.unref()
  return close
}

function endAll(): void {
  listening = undefined
  for (const { onEnd } of [...subscribers]) onEnd()
  subscribers.clear()
}

/** Hear what changes in a practice from now on, once the process listens; the caller calls what it returns when it stops. */
export async function subscribe(subscriber: LiveSubscriber): Promise<() => void> {
  listening ??= connect().catch((error: unknown) => {
    listening = undefined
    throw error
  })
  await listening
  subscribers.add(subscriber)
  return () => subscribers.delete(subscriber)
}

/** End every stream and the connection behind them, for a clean stop. */
export async function stopListening(): Promise<void> {
  const close = await listening?.catch(() => undefined)
  endAll()
  await close?.()
}
