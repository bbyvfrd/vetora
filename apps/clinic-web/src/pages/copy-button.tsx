import { Button } from '@vetora/ui'
import { useState } from 'react'

/** Copies what the page shows once, and says so on the button; where the browser refuses, the text is there to select. */
export function CopyButton({ text, label, copied }: { text: string; label: string; copied: string }) {
  const [done, setDone] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setDone(true)
    } catch {
      setDone(false)
    }
  }
  return (
    <Button icon={done ? 'check' : 'content_copy'} fullWidth onClick={() => void copy()}>
      {done ? copied : label}
    </Button>
  )
}
