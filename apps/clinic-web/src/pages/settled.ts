import { useEffect, useState } from 'react'

/** How long typing pauses before a search runs. */
const searchAfter = 300

/** The text once typing has paused: what a search on the server is asked for. */
export function useSettled(text: string): string {
  const [settled, setSettled] = useState(text)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), searchAfter)
    return () => clearTimeout(timer)
  }, [text])
  return settled
}
