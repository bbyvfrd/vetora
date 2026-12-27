import * as React from 'react'

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'

/** The elements around one, the nearest first, the page itself left out. */
function ancestors(el: HTMLElement | null) {
  const around: HTMLElement[] = []
  for (let at = el?.parentElement; at && at !== document.body; at = at.parentElement) around.push(at)
  return around
}

/** Focus an element that takes none of its own accord, until the focus moves on. */
function focusPlace(place: HTMLElement | undefined) {
  if (!place) return
  if (!place.matches(FOCUSABLE)) {
    place.tabIndex = -1
    place.addEventListener('blur', () => place.removeAttribute('tabindex'), { once: true })
  }
  place.focus({ preventScroll: true })
}

/**
 * What every modal surface does: takes focus when it opens, keeps Tab inside, closes on Escape,
 * stops the page behind from scrolling and gives focus back when it closes. Internal.
 */
export function useModal(open: boolean, onClose: () => void, dismissible: boolean) {
  const panel = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    const around = ancestors(previous)
    const el = panel.current
    // Take focus only when the page itself has it, so a modal opened in a background frame does not pull focus away.
    const moved = !!el && document.hasFocus()
    if (el && moved) {
      const first = el.querySelector<HTMLElement>('[autofocus]') || el
      first.focus({ preventScroll: true })
    }
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = overflow
      if (!moved || !previous?.focus) return
      previous.focus({ preventScroll: true })
      // What the modal did can take the control that opened it off the page, now or once the page has drawn the answer
      // (a payment refunded in full has no Refund any more): the focus goes to what was around it, not to the page's top.
      requestAnimationFrame(() => {
        if (previous.isConnected || document.activeElement !== document.body) return
        focusPlace(around.find((place) => place.isConnected))
      })
    }
  }, [open])

  // A control that is switched off while it has the focus (a button that saves) drops it to the page behind, where
  // neither Escape nor Tab reaches the modal any more: the modal takes it back.
  React.useEffect(() => {
    if (open && document.hasFocus() && document.activeElement === document.body) {
      panel.current?.focus({ preventScroll: true })
    }
  })

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && dismissible) {
      e.stopPropagation()
      onClose()
      return
    }
    if (e.key !== 'Tab' || !panel.current) return
    const items = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE))
    if (items.length === 0) {
      e.preventDefault()
      return
    }
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    if (e.shiftKey && (active === first || active === panel.current)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && active === last) {
      e.preventDefault()
      first.focus()
    }
  }

  return { panel, onKeyDown }
}
