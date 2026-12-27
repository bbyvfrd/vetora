import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { Me } from '@vetora/contracts'
import { Banner, toast } from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { refreshPatients } from '../api/patients'
import { practiceParams } from '../api/practice'
import { refusalsOf } from '../api/refusals'
import { scheduleKey, startVisit } from '../api/schedule'
import { visitsTodayKey } from '../api/visits'
import { uuidv7 } from '../ids'
import { ChangeProblem, isDeceased } from './changes'

/**
 * What is done to somebody's turn from Today and from an appointment (spec #79, stories 7, 10 and 11): check in, and
 * start the visit. Each press that is tried again goes under the same id, so it is done once.
 */

/** The turn is no longer where the page shows it: a colleague was quicker. */
class TurnChanged extends Error {}

/** The patient is in the Queue already, under another arrival or as an earlier try put them there. */
export class AlreadyQueued extends Error {}

/** The patient's death is recorded: nobody books or sees them (PT-4). */
export class Deceased extends Error {}

/** An id for each thing a page makes something of, kept until it is made. */
function useIdsFor() {
  const [ids] = useState(() => new Map<string, string>())
  return {
    of(key: string): string {
      const id = ids.get(key) ?? uuidv7()
      ids.set(key, id)
      return id
    },
    made: (key: string) => void ids.delete(key),
  }
}

/** Refuse an answer that is not one: a turn that moved on, a patient who waits already, or anything else not saved. */
export function settle(response: Response, what: string, error?: unknown): void {
  if (response.ok) return
  if (refusalsOf(error).some(({ code }) => code === 'waiting')) throw new AlreadyQueued(what)
  if (isDeceased(error)) throw new Deceased(what)
  if (response.status === 409 || response.status === 404) throw new TurnChanged(what)
  throw new Error(`${what} answered ${response.status}`)
}

/** Mark the client of an appointment as arrived. */
export function useCheckIn(me: Me) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const ids = useIdsFor()
  return useMutation({
    mutationFn: async (appointmentId: string) => {
      const { response, error } = await api.PUT('/api/p/{practiceId}/arrivals/{arrivalId}', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, arrivalId: ids.of(appointmentId) } },
        body: { appointmentId },
      })
      settle(response, 'check in', error)
    },
    onSuccess: (_, appointmentId) => {
      ids.made(appointmentId)
      toast({ title: t('toast.queue.added'), status: 'success' })
    },
    // The Queue and the Schedule, and what is booked on the patient's own page.
    onSettled: () => refreshPatients(queryClient, me),
  })
}

/** Whose visit starts: somebody in the Queue, or the client of a house call. */
type Turn = { arrivalId: string; appointmentId?: never } | { appointmentId: string; arrivalId?: never }

/** Start the visit of somebody in the Queue, or a house call, and open it. */
export function useStartVisit(me: Me) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const ids = useIdsFor()
  return useMutation({
    mutationFn: async (turn: Turn) => {
      const visitId = ids.of(turn.arrivalId ?? turn.appointmentId)
      const { response } = await startVisit(me, visitId, turn)
      settle(response, 'start visit')
      return visitId
    },
    onSuccess: (visitId) => navigate({ to: '/visits/$visitId', params: { visitId } }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: scheduleKey(me) })
      void queryClient.invalidateQueries({ queryKey: visitsTodayKey(me) })
    },
  })
}

/** Why the last press did nothing. */
export function TurnProblem({ error }: { error: Error | null }) {
  const { t } = useTranslation()
  if (!error) return null
  if (error instanceof AlreadyQueued) {
    return (
      <Banner status="warning" title={t('error.queued.title')}>
        {t('error.queued.body')}
      </Banner>
    )
  }
  if (error instanceof Deceased) return <ChangeProblem problem="deceased" />
  return error instanceof TurnChanged ? (
    <Banner status="warning" title={t('error.turn.title')}>
      {t('error.turn.body')}
    </Banner>
  ) : (
    <Banner status="danger" title={t('error.save.title')}>
      {t('error.save.body')}
    </Banner>
  )
}
