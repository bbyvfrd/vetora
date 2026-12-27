import type { Me } from '@vetora/contracts'
import { useEffect, useState } from 'react'
import { practiceToday } from '../time'

const TICK_MS = 30_000

/** The present moment, kept current while the page is open: for a wait that grows and the line across the Schedule. */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), TICK_MS)
    return () => clearInterval(timer)
  }, [])
  return now
}

/** The practice's today, which becomes tomorrow on a page left open overnight. */
export function useToday(me: Me): string {
  useNow()
  return practiceToday(me.practice.timeZone)
}
