import type { QueryClient } from '@tanstack/react-query'
import { LOCATION_HEADER, type Me } from '@vetora/contracts'
import { useSyncExternalStore } from 'react'

/**
 * What every practice request carries (spec 0001, "Tenancy": Request context; #21), from `/api/me`: the practice in
 * the path and the location in the header, the one this computer works at. Apart from session.ts,
 * so the contracts' schemas load with the pages that call practice routes, not with the shell.
 */
export function practiceParams(me: Me) {
  return {
    path: { practiceId: me.practice.id },
    header: { [LOCATION_HEADER]: locationOf(me)?.id ?? '' },
  }
}

const branchKey = (me: Me) => `vetora.branch.${me.practice.id}`
/** Read once, so a page open in another tab stays at the branch it was opened for. */
const chosen = new Map<string, string | null>()
const listeners = new Set<() => void>()

function chosenBranch(me: Me): string | null {
  const key = branchKey(me)
  if (!chosen.has(key)) {
    let stored: string | null = null
    try {
      stored = localStorage.getItem(key)
    } catch {
      // Storage turned off: the choice lasts as long as the page.
    }
    chosen.set(key, stored)
  }
  return chosen.get(key) ?? null
}

/** The location a request is made for, and a printed document names: the branch this computer is at, else the main one. */
export const locationOf = (me: Me) => {
  const branch = chosenBranch(me)
  return me.locations.find(({ id }) => id === branch) ?? me.locations.find((item) => item.isDefault) ?? me.locations[0]
}

/**
 * Put this computer at a branch (#104), whoever signs in at it next. Every list kept so far is the other branch's, and is
 * asked for again; who is signed in is the same.
 */
export function chooseBranch(queryClient: QueryClient, me: Me, locationId: string) {
  chosen.set(branchKey(me), locationId)
  try {
    localStorage.setItem(branchKey(me), locationId)
  } catch {
    // Storage turned off: the choice lasts as long as the page.
  }
  for (const listener of listeners) listener()
  void queryClient.resetQueries({ predicate: ({ queryKey }) => queryKey[0] !== 'me' })
}

const listen = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
/** The same location for what shows its name, which changes with the choice. */
export const useLocationOf = (me: Me) => useSyncExternalStore(listen, () => locationOf(me))
