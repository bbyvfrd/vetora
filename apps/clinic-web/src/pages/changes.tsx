import { Banner } from '@vetora/ui'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { refusalsOf } from '../api/refusals'

/**
 * How the invoice and Prescription cards change a versioned record (#25, #43): one change at a time, each
 * after the answer of the one before, so quick clicks never refuse each other; and the banner saying why the last one
 * did not go through.
 */

/** Not saved, beaten by a colleague's change, for more than there is in stock, for a dead patient (PT-4), or booked by a colleague for the same thing due (#93). */
export type Problem = 'save' | 'conflict' | 'short' | 'deceased' | 'dueBooked'

/** Whether an answer says that the patient's death is recorded. */
export const isDeceased = (error: unknown) => refusalsOf(error).some(({ code }) => code === 'deceased')

type Change<T> = () => Promise<{ data?: T; error?: unknown; response: Response }>

/**
 * The queue of a card's changes. `apply` puts an answer in the record's place; `conflicts` are the statuses that say
 * the record moved on: a stale version, and any other the card's routes mean it by. `sending` while one is on its way.
 */
export function useChanges<T>(apply: (answer: T) => void, conflicts: readonly number[] = [412]) {
  const [problem, setProblem] = useState<Problem>()
  const [waiting, setWaiting] = useState(0)
  const queue = useRef<Promise<unknown>>(Promise.resolve())

  /** Send one change after those before it. Whether it went through. */
  function send(change: Change<T>): Promise<boolean> {
    setWaiting((count) => count + 1)
    const sent = queue.current.then(async () => {
      try {
        const { data, error, response } = await change()
        if (data) {
          apply(data)
          setProblem(undefined)
          return true
        }
        if (refusalsOf(error).some(({ code }) => code === 'more_than_on_hand')) setProblem('short')
        else if (isDeceased(error)) setProblem('deceased')
        else setProblem(conflicts.includes(response.status) ? 'conflict' : 'save')
      } catch {
        setProblem('save')
      }
      return false
    })
    queue.current = sent
    void sent.then(() => setWaiting((count) => count - 1))
    return sent
  }

  return { send, sending: waiting > 0, problem, clearProblem: () => setProblem(undefined) }
}

/** Why the last change did not go through; `onReload` reads the record as it now stands. */
export function ChangeProblem({ problem, onReload }: { problem?: Problem; onReload?: () => void }) {
  const { t } = useTranslation()
  if (!problem) return null
  if (problem === 'short') {
    return (
      <Banner status="danger" title={t('error.notEnough.title')}>
        {t('error.notEnough.body')}
      </Banner>
    )
  }
  if (problem === 'deceased') {
    return (
      <Banner status="warning" title={t('error.deceased.title')}>
        {t('error.deceased.body')}
      </Banner>
    )
  }
  if (problem === 'dueBooked') {
    return (
      <Banner status="warning" title={t('error.dueBooked.title')}>
        {t('error.dueBooked.body')}
      </Banner>
    )
  }
  if (problem === 'save') {
    return (
      <Banner status="danger" title={t('error.save.title')}>
        {t('error.save.body')}
      </Banner>
    )
  }
  return (
    <Banner
      status="danger"
      title={t('error.conflict.title')}
      action={onReload && { label: t('error.conflict.button'), onClick: onReload }}
    >
      {t('error.conflict.body')}
    </Banner>
  )
}
