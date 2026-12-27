import { createRoute, type RouteHandler, z } from '@hono/zod-openapi'
import { type LiveTopic, PracticePath } from '@vetora/contracts'
import { streamSSE } from 'hono/streaming'
import { type LiveSubscriber, subscribe } from '../platform/live.js'
import { log, scrubError } from '../platform/log.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { admit, refusals } from './practice-context.js'

/**
 * Live updates (spec 0001; spec #79, story 13; #81): a stream that names what changed in the practice, for the pages that
 * show it to ask again. It says no more than the topic, so it takes no location, and it holds no transaction open.
 */

/** Often enough that no proxy on the way takes the stream for a dead one. */
const PING_MS = 25_000

/** A stream ends after this long; the browser opens the next one, and who may read is asked again. */
const LIFETIME_MS = 10 * 60_000

export const eventsRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/events',
  summary: 'What changes, as it changes',
  description:
    'A stream of server sent events, one `change` event for each topic that changed in the practice, its data the topic alone. A page that shows the topic asks again; one that lost the stream asks for everything once it is back.',
  request: { params: PracticePath },
  responses: {
    200: { description: 'The stream', content: { 'text/event-stream': { schema: z.string() } } },
    401: refusals[401],
    403: refusals[403],
    503: { description: 'The practice is being updated, or live updates are not to be had (problem details)' },
  },
})

export const getEvents: RouteHandler<typeof eventsRoute, Env> = async (c) => {
  const admitted = await admit(c, 'keepSchedule')
  if (admitted instanceof Response) return admitted
  const changed = new Set<LiveTopic>()
  let ended = false
  let wake = () => {}
  const subscriber: LiveSubscriber = {
    schemaName: admitted.registered.schemaName,
    onTopic: (topic) => {
      changed.add(topic)
      wake()
    },
    onEnd: () => {
      ended = true
      wake()
    },
  }
  let stop: () => void
  try {
    stop = await subscribe(subscriber)
  } catch (error) {
    log.warn({ requestId: c.get('requestId'), err: scrubError(error) }, 'live updates could not be listened to')
    return problem(c, 503, 'Live updates are not to be had')
  }
  // Nothing between here and the browser may hold the stream back.
  c.header('x-accel-buffering', 'no')
  return streamSSE(c, async (stream) => {
    const until = Date.now() + LIFETIME_MS
    stream.onAbort(subscriber.onEnd)
    try {
      // Sent at once, so the browser knows it is connected.
      await stream.write(': open\n\n')
      while (!ended && !stream.aborted && Date.now() < until) {
        if (changed.size === 0) {
          let timer: NodeJS.Timeout | undefined
          await new Promise<void>((resolve) => {
            wake = resolve
            timer = setTimeout(resolve, PING_MS)
          })
          clearTimeout(timer)
        }
        const topics = [...changed]
        changed.clear()
        for (const topic of topics) await stream.writeSSE({ event: 'change', data: topic })
        if (topics.length === 0 && !ended) await stream.write(': still here\n\n')
      }
    } finally {
      stop()
    }
  })
}
