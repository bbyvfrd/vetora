import { useQueryClient } from '@tanstack/react-query'
import { LiveTopic, type Me } from '@vetora/contracts'
import { useEffect, useState } from 'react'
import { scheduleKey } from './api/schedule'
import { visitsTodayKey } from './api/visits'

/** A connection the server closes on purpose is back sooner than this, and nobody is told. */
const PAUSED_AFTER_MS = 5_000
/** How often everything is asked again while there is no connection. */
const POLL_MS = 30_000
/** How long until a stream that was refused, which the browser gives up on, is asked for again. */
const RETRY_MS = 10_000

/** What each topic covers: the queries a change of it makes stale. */
const keys = { schedule: scheduleKey, visits: visitsTodayKey } as const satisfies Record<LiveTopic, unknown>

/**
 * Live updates (spec 0001; spec #79, story 13), for as long as the page is open: the server names what changed and the
 * page asks for it again. Each connection asks for everything once, since what changed before it was not heard; without
 * one, everything is asked again every 30 seconds. Whether the page has been without one for long enough to say so.
 */
export function useLiveUpdates(me: Me): boolean {
  const queryClient = useQueryClient()
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    let source: EventSource
    let retry: ReturnType<typeof setTimeout> | undefined
    let lost: ReturnType<typeof setTimeout> | undefined
    let poll: ReturnType<typeof setInterval> | undefined

    const refresh = (topic: LiveTopic) => void queryClient.invalidateQueries({ queryKey: keys[topic](me) })
    const refreshAll = () => LiveTopic.options.forEach(refresh)
    const found = () => {
      clearTimeout(lost)
      clearInterval(poll)
      lost = undefined
      setPaused(false)
      refreshAll()
    }
    const dropped = () => {
      lost ??= setTimeout(() => {
        setPaused(true)
        refreshAll()
        poll = setInterval(refreshAll, POLL_MS)
      }, PAUSED_AFTER_MS)
      if (source.readyState === EventSource.CLOSED) retry = setTimeout(connect, RETRY_MS)
    }
    const connect = () => {
      source = new EventSource(`/api/p/${me.practice.id}/events`)
      source.addEventListener('open', found)
      source.addEventListener('error', dropped)
      source.addEventListener('change', ({ data }: MessageEvent) => {
        const topic = LiveTopic.safeParse(data)
        if (topic.success) refresh(topic.data)
      })
    }
    connect()
    return () => {
      clearTimeout(retry)
      clearTimeout(lost)
      clearInterval(poll)
      source.close()
    }
  }, [queryClient, me])
  return paused
}
