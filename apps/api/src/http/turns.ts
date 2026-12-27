import type { MiddlewareHandler } from 'hono'
import type { Env } from './env.js'

/** Runs what it is given, at most so many at once, the rest in the order they came. */
export function turns(most: number) {
  let running = 0
  const waiting: (() => void)[] = []
  return async (run: () => Promise<void>) => {
    if (running < most) running += 1
    else await new Promise<void>((resolve) => waiting.push(resolve))
    try {
      await run()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else running -= 1
    }
  }
}

/**
 * Requests that hold a connection of the pool the practices share while something slower than the database answers, or
 * while they ask for a second one: so many of a kind at once, the others waiting before their transaction opens
 * (docs/database.md).
 */
const waitsFor =
  (inTurn: ReturnType<typeof turns>): MiddlewareHandler<Env> =>
  (_c, next) =>
    inTurn(next)

/** On their way to or from the storage. */
export const storing = turns(3)
export const waitForStorage = waitsFor(storing)
/** At the renderer, and what it printed on its way to the storage. */
export const waitForRenderer = waitsFor(turns(3))
/** A login written on a connection of its own beside the practice's transaction. */
export const waitForLogins = waitsFor(turns(2))
