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
