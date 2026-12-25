import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Me, StockUnit, UsableLots } from '@vetora/contracts'
import { formatDate, Select } from '@vetora/ui'
import type { TFunction } from 'i18next'
import { useEffect, useEffectEvent, useState } from 'react'
import type { FieldError } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { visitInvoiceQuery } from '../api/invoices'
import { productsQuery, usableLotsQuery } from '../api/prescriptions'
import { visitQuery, visitsTodayQuery } from '../api/visits'
import { uuidv7 } from '../ids'
import { amountIn } from '../units'
import type { Problem } from './changes'

/**
 * What Dispense (#45, `DispenseDialog.tsx`) and Give (#46, `GivenCard.tsx`) share: a medicine taken from a batch and
 * charged on the visit's invoice (spec #41, "Web app"). The act's id is made once, so a retry changes nothing. After
 * it, and after a refusal, the batches, the invoice and what the act shows are read again, so a refusal is worded by
 * what stands now: a quantity or a batch that no longer fits is said under its field. An answer lost on the way ends
 * well too: once the invoice read again charges the act, it was done, and nobody is asked for it twice.
 */

export type Lot = UsableLots['lots'][number]

/** Refused by a rule a field can mend: more than is left, more than the batch holds, or a batch no longer usable. */
export type FieldRefusal = 'left' | 'onHand' | 'batchGone'
const fieldRefusals: Record<string, FieldRefusal | undefined> = {
  'vetora.more_than_prescribed': 'left',
  'vetora.stock_below_zero': 'onHand',
  'vetora.lot_not_usable': 'batchGone',
}

type Act<Body, Answer> = {
  me: Me
  visitId: string
  productId: string
  /** Send it under its id. */
  send: (id: string, body: Body) => Promise<{ data?: Answer; error?: unknown; response: Response }>
  /** Put the answer where the page shows it. */
  apply: (answer: Answer) => void
  /** Read again what the act shows, beside the batches and the invoice. */
  readAgain: () => Promise<unknown>
  /** Rules that end it, which its own page words: nothing the person typed can mend them. */
  endings: readonly string[]
  /** Say that it was done, also when its form is closed by then. */
  onDone: () => void
  /** Close its form, while it is still open. */
  onClose: () => void
}

export function useMedicineAct<Body extends { lotId: string }, Answer>({
  me,
  visitId,
  productId,
  send,
  apply,
  readAgain,
  endings,
  onDone,
  onClose,
}: Act<Body, Answer>) {
  const queryClient = useQueryClient()
  const [id, setId] = useState(uuidv7)
  const [problem, setProblem] = useState<Problem>()
  const lotsQuery = usableLotsQuery(me, productId)
  const invoiceQuery = visitInvoiceQuery(me, visitId)
  const lots = useQuery(lotsQuery)
  const charged = useQuery(invoiceQuery).data?.lines.some((line) => line.actId === id) ?? false

  const readAll = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: lotsQuery.queryKey }),
      queryClient.invalidateQueries({ queryKey: invoiceQuery.queryKey }),
      readAgain(),
    ])

  const wasDone = () => {
    void queryClient.invalidateQueries({ queryKey: visitsTodayQuery(me).queryKey })
    onDone()
  }

  const act = useMutation({
    /**
     * Whether it was done, or the rule that refused it. None is named when an earlier try went through as it was then,
     * nor when what it needs is there no more: the visit cancelled, or the product taken off the list.
     */
    mutationFn: async (body: Body): Promise<{ done: boolean; gone?: boolean; rule?: string }> => {
      const { data, error, response } = await send(id, body)
      if (data) apply(data)
      else if (response.status !== 409 && response.status !== 404)
        throw new Error(`a medicine act answered ${response.status}`)
      // Read before the form answers: the invoice has a line more, and a refusal is worded by what stands now.
      await readAll()
      return {
        done: data !== undefined,
        gone: response.status === 404,
        rule: (error as { code?: string } | undefined)?.code,
      }
    },
    onSuccess: ({ done, rule = '' }) => {
      if (!done) {
        if (!fieldRefusals[rule] && !endings.includes(rule)) setProblem('conflict')
        return
      }
      wasDone()
    },
    onError: () => {
      setProblem('save')
      // Its answer may be all that was lost: what stands, here and when it is opened again, is read afresh.
      void readAll()
    },
  })

  // The answer was lost, and what was read since shows the act: it went through.
  const landed = problem === 'save' && charged
  const settle = useEffectEvent(() => {
    wasDone()
    onClose()
  })
  useEffect(() => {
    if (landed) settle()
  }, [landed])

  return {
    lots,
    problem,
    pending: act.isPending,
    /** The rule that refused the last try. */
    rule: act.data?.rule,
    /** Send what is typed. Why a field no longer fits, when that is why it was refused. */
    send: async (body: Body): Promise<FieldRefusal | undefined> => {
      setProblem(undefined)
      const outcome = await act
        // Answered after its form was closed, it does not close the next one.
        .mutateAsync(body, { onSuccess: ({ done }) => done && onClose() })
        .catch(() => undefined)
      const refusal = fieldRefusals[outcome?.rule ?? '']
      // Emptied meanwhile, a batch is not offered any more: another is chosen, not a smaller quantity.
      const offered = queryClient.getQueryData(lotsQuery.queryKey)?.some((lot) => lot.id === body.lotId)
      return refusal === 'onHand' && !offered ? 'batchGone' : refusal
    },
    /** Refresh, after a conflict: what the earlier try did stands, and what is typed now is another act. */
    refresh: async () => {
      await Promise.all([
        readAll(),
        // A cancelled visit is read as none: the page then says so, instead of showing it as it was.
        act.data?.gone && queryClient.resetQueries({ queryKey: visitQuery(me, visitId).queryKey }),
        queryClient.invalidateQueries({ queryKey: productsQuery(me).queryKey }),
      ])
      setId(uuidv7())
      setProblem(undefined)
    },
  }
}

type BatchSelectProps = {
  /** At least one. */
  lots: Lot[]
  chosen: Lot | undefined
  unit: StockUnit
  name: string
  onChange: (lotId: string) => void
  onBlur: () => void
}

/** Which batch it comes from, the one that expires first already chosen; its expiry and what it holds under it. */
export function BatchSelect({ lots, chosen, unit, name, onChange, onBlur }: BatchSelectProps) {
  const { t } = useTranslation()
  return (
    <Select
      label={t('batch.label')}
      required
      placeholder={chosen ? undefined : t('action.select')}
      options={lots.map((lot) => ({
        value: lot.id,
        label: [lot.number, formatDate(lot.expiryOn), lot.stockLocation].filter(Boolean).join(' · '),
      }))}
      name={name}
      value={chosen?.id ?? ''}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onBlur}
      hint={
        chosen &&
        [
          t('batch.expiry', { date: formatDate(chosen.expiryOn) }),
          t('batch.onHand', { amount: amountIn(t, chosen.onHand, unit) }),
        ].join(' · ')
      }
      // The one chosen is no longer among them: emptied, expired or put aside since.
      error={chosen ? undefined : t('field.batchGone')}
    />
  )
}

/** What is wrong with the quantity taken, against what the batch chosen holds. */
export function quantityError(t: TFunction, error: FieldError | undefined, chosen: Lot | undefined, unit: StockUnit) {
  if (!error) return undefined
  // With no batch chosen, only the batch is asked for.
  if (error.message === 'onHand')
    return chosen && t('field.quantityOnHand', { amount: amountIn(t, chosen.onHand, unit) })
  return t('field.quantity')
}
