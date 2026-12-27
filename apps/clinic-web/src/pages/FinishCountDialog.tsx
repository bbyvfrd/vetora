import { zodResolver } from '@hookform/resolvers/zod'
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query'
import { countDifference, type Me, STOCK_REASON_MAX, type StockCount, StockCountClose } from '@vetora/contracts'
import { Banner, Button, Dialog, formatNumber, TextField, toast } from '@vetora/ui'
import { type FormEvent, useId } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { refusalsOf } from '../api/refusals'
import { countedKey, stockCountQuery, stockKey } from '../api/stock'
import { stacked } from './stacked'

/** Asked for only when something differs. */
const Reason = z.object({ reason: StockCountClose.shape.reason.unwrap() })
type Reason = z.infer<typeof Reason>

type FinishCountDialogProps = {
  me: Me
  /** The count as it stands: a number saved as this opened is in it. */
  count: StockCount
  /** The count is being read again. */
  reading: boolean
  /** Something typed is not saved, and its field says why. */
  unsaved: boolean
  /** The batches that hold less by now than their difference takes. */
  onCountAgain: (lotIds: string[]) => void
  onClose: () => void
}

/** Finish a count (#72): how many batches differ and how many were not counted, and one reason for the differences. */
export function FinishCountDialog({ me, count, reading, unsaved, onCountAgain, onClose }: FinishCountDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const { control, handleSubmit } = useForm<Reason>({
    resolver: zodResolver(Reason),
    mode: 'onTouched',
    defaultValues: { reason: '' },
  })
  const saving = useIsMutating({ mutationKey: countedKey(count.id) }) > 0
  const differing = count.lines.filter((line) => countDifference(line)).length
  const left = count.lines.filter(({ counted }) => counted === null).length

  const finish = useMutation({
    /** The batches to count again, or that a colleague changed it meanwhile: a batch differs now, or it is closed. */
    mutationFn: async (reason: string | null): Promise<string[] | 'finished' | 'changed'> => {
      const { data, error } = await api.POST('/api/p/{practiceId}/stock/counts/{countId}/close', {
        params: { header: practiceParams(me).header, path: { practiceId: me.practice.id, countId: count.id } },
        body: { reason },
      })
      if (data) return 'finished'
      const refusals = refusalsOf(error)
      const code = refusals[0]?.code
      if (code === 'reason_required' || code === 'closed') return 'changed'
      if (code !== 'count_again') throw new Error('the count was not finished')
      return refusals.map(({ path }) => String(path[1]))
    },
    onSuccess: async (outcome) => {
      if (outcome !== 'finished') {
        await queryClient.invalidateQueries({ queryKey: stockCountQuery(me, count.id).queryKey })
        return outcome === 'changed' ? undefined : onCountAgain(outcome)
      }
      void queryClient.invalidateQueries({ queryKey: stockKey(me) })
      toast({ title: t('toast.stock.counted'), status: 'success' })
      onClose()
    },
    // Finished perhaps, with only the answer lost: the page then shows it so, and this has nothing left to ask.
    onError: () => void queryClient.invalidateQueries({ queryKey: stockKey(me) }),
  })
  const submit =
    differing > 0
      ? handleSubmit(({ reason }) => finish.mutate(reason))
      : (event: FormEvent) => {
          event.preventDefault()
          finish.mutate(null)
        }
  const isClosed = count.closed !== null
  return (
    <Dialog
      open
      size="sm"
      title={t('stockCount.finish')}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={onClose}>{t(isClosed || unsaved ? 'action.close' : 'action.cancel')}</Button>
          {isClosed || unsaved ? null : (
            <Button variant="primary" type="submit" form={formId} loading={saving || reading || finish.isPending}>
              {t('stockCount.finish')}
            </Button>
          )}
        </>
      }
    >
      {isClosed ? (
        <Banner
          status="info"
          title={count.closed?.by.id === me.id ? t('toast.stock.counted') : t('error.countClosed.title')}
        />
      ) : unsaved ? (
        <Banner status="danger" title={t('error.countUnsaved.title')}>
          {t('error.countUnsaved.body')}
        </Banner>
      ) : (
        <form id={formId} noValidate style={stacked} onSubmit={submit}>
          {finish.isError ? (
            <Banner status="danger" title={t('error.save.title')}>
              {t('error.save.body')}
            </Banner>
          ) : null}
          <div role="status">
            <p>{t('stockCount.differing', { number: formatNumber(differing) })}</p>
            {left > 0 ? <p>{t('stockCount.notCounted', { number: formatNumber(left) })}</p> : null}
          </div>
          {differing > 0 ? (
            <Controller
              control={control}
              name="reason"
              render={({ field, fieldState }) => (
                <TextField
                  label={t('stock.reason')}
                  required
                  maxLength={STOCK_REASON_MAX}
                  autoComplete="off"
                  {...field}
                  error={fieldState.error ? t('field.reason') : undefined}
                />
              )}
            />
          ) : null}
          <p>{t('stockCount.after')}</p>
        </form>
      )}
    </Dialog>
  )
}
