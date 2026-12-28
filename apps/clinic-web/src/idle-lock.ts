import type { Me } from '@vetora/contracts'
import { useEffect } from 'react'

/**
 * When a computer locks (#103; ADR 0019): after the practice's minutes with nobody at it, counted for all its tabs
 * together, a page opened again later included. Only the page knows whether anybody is there; the API keeps that it is
 * locked. A person without a PIN is never locked out, since nobody could open it as them.
 */

const activeKey = 'vetora.lastActive'
/** Written when a tab locks or opens the computer, or signs out, so the others hear it (the storage event). */
const lockKey = 'vetora.lock'

/** Often enough for minutes, seldom enough for a pointer that moves. */
const NOTE_EVERY_MS = 5_000
const CHECK_EVERY_MS = 10_000

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value)
  } catch {
    // storage may be unavailable (private mode): each tab then locks when the API says so
  }
}

let noted = 0

/** Somebody is at the computer now. */
export function noteActivity(): void {
  noted = Date.now()
  write(activeKey, String(noted))
}

/** Whether nobody has been at the computer for this person's clinic's minutes. */
export function leftAlone(me: Me): boolean {
  if (!me.hasPin) return false
  const last = Number(read(activeKey)) || noted
  return last > 0 && Date.now() - last >= me.practice.lockAfterMinutes * 60_000
}

/** Where the person who locked it was, for them alone to go back to: a path of ids, nothing else of the page. */
let left: { personId: string; href: string } | undefined
export const rememberPlace = (personId: string, href: string): void => {
  left = { personId, href }
}
export const placeOf = (personId: string): string | undefined => (left?.personId === personId ? left.href : undefined)

/** What one tab did to the whole computer. */
export type TabsState = 'locked' | 'open' | 'signedOut'

/** Tell the other tabs that the computer is locked, open again, or signed out of. */
export const tellTabs = (state: TabsState): void => write(lockKey, `${state} ${Date.now()}`)

/** Hear the other tabs lock the computer, open it or sign out. */
export function useOtherTabs(onState: (state: TabsState) => void): void {
  useEffect(() => {
    const hear = ({ key, newValue }: StorageEvent) => {
      if (key === lockKey && newValue) onState(newValue.split(' ')[0] as TabsState)
    }
    window.addEventListener('storage', hear)
    return () => window.removeEventListener('storage', hear)
  }, [onState])
}

/**
 * Lock when nobody has been at the computer for long enough, while a signed in page is open. Without a PIN it only notes
 * that somebody is there, so that a first PIN does not find the computer long left alone.
 */
export function useIdleLock(me: Me, lock: () => void): void {
  useEffect(() => {
    const check = (): boolean => {
      if (!leftAlone(me)) return false
      lock()
      return true
    }
    // The first touch after a long absence locks too: a sleeping computer's timers had stopped.
    const active = () => {
      if (Date.now() - noted > NOTE_EVERY_MS && !check()) noteActivity()
    }
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const
    for (const event of events) window.addEventListener(event, active, { capture: true, passive: true })
    document.addEventListener('visibilitychange', check)
    const timer = setInterval(check, CHECK_EVERY_MS)
    return () => {
      for (const event of events) window.removeEventListener(event, active, { capture: true })
      document.removeEventListener('visibilitychange', check)
      clearInterval(timer)
    }
  }, [me, lock])
}
