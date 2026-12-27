import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import { type Me, NewDayClose, type Till } from '@vetora/contracts'
import { Banner, Button, Dialog, formatDate, formatMinorUnits, parseMinorUnits, TextField, toast } from '@vetora/ui'
import { useId, useState } from 'react'
import { Controller, useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { tillQuery } from '../api/till'
import { uuidv7 } from '../ids'
import { differenceText } from './till-difference'
import { typedMoney } from './typed-amount'

/**
 * Close day (#64; spec #59, stories 15 and 17): the day's cash, the cash counted, the difference said as it is typed,
 * and a note for it. It keeps the day as the person read it and closes against that cash, whatever the page behind it
 * reads again: a payment recorded while they counted is said when they close, with the new amount, and what was typed
 * stays.
 */

const NOTE_MAX = NewDayClose.shape.note.unwrap().maxLength ?? undefined

type CloseDayDialogProps = {
  me: Me
  /** The day as the page showed it when the dialog was opened. */
  till: Till
  onClose: () => void
}

export function CloseDayDialog({ me, till: opened, onClose }: CloseDayDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  // Made once, when the dialog opens: every try sends the same id.
  const [closeId] = useState(uuidv7)
  const [till, setTill] = useState(opened)
  const [problem, setProblem] = useState<'save' | 'cash-changed' | 'closed'>()
  const { currency, totals, day } = till
  const dayQuery = tillQuery(me, day)
  const fields = z.object({
    counted: typedMoney(currency).pipe(NewDayClose.shape.countedCashMinor),
    note: z.union([z.string().trim().length(0), NewDayClose.shape.note.unwrap()]),
  })
  const { control, handleSubmit, formState } = useForm<z.input<typeof fields>, unknown, z.output<typeof fields>>({
    resolver: zodResolver(fields),
    mode: 'onTouched',
    defaultValues: { counted: '', note: '' },
  })
  const counted = parseMinorUnits(useWatch({ control, name: 'counted' }), currency)

  const closeDay = handleSubmit(async ({ counted: countedCashMinor, note }) => {
    setProblem(undefined)
    try {
      const { data, error, response } = await api.PUT('/api/p/{practiceId}/till/closes/{closeId}', {
        params: { header: practiceParams(me).header, path: { practiceId: me.practice.id, closeId } },
        body: { day, expectedCashMinor: totals.cashMinor, countedCashMinor, note: note || null },
      })
      if (response.status === 409) {
        const refusal = error as { errors?: { code?: string }[] } | undefined
        setTill(await queryClient.fetchQuery(dayQuery))
        return setProblem(refusal?.errors?.[0]?.code === 'cash_changed' ? 'cash-changed' : 'closed')
      }
      if (!data) return setProblem('save')
      queryClient.setQueryData(dayQuery.queryKey, data)
      toast({ title: t('toast.day.closed'), status: 'success' })
      onClose()
    } catch {
      setProblem('save')
    }
  })
  /** Closed after a try with no answer, which may have been saved: the page shows what the API holds. */
  const close = () => {
    if (problem) void queryClient.invalidateQueries({ queryKey: dayQuery.queryKey })
    onClose()
  }

  return (
    <Dialog
      open
      size="sm"
      title={`${t('till.close')}: ${formatDate(day)}`}
      onClose={close}
      closeLabel={t('action.close')}
      footer={
        problem === 'closed' ? (
          <Button onClick={close}>{t('action.close')}</Button>
        ) : (
          <>
            <Button onClick={close}>{t('action.cancel')}</Button>
            <Button variant="primary" type="submit" form={formId} loading={formState.isSubmitting}>
              {t('till.close')}
            </Button>
          </>
        )
      }
    >
      {problem === 'closed' ? (
        <Banner status="danger" title={t('error.dayClosed.title')}>
          {till.close?.id === closeId
            ? t('error.dayClosed.own', { amount: formatMinorUnits(till.close.countedCashMinor, currency) })
            : t('error.dayClosed.body')}
        </Banner>
      ) : (
        <form
          id={formId}
          noValidate
          // Layout glue: the fields stacked with the form section's gap.
          style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}
          onSubmit={closeDay}
        >
          {problem ? (
            <Banner
              status="danger"
              title={problem === 'cash-changed' ? t('error.cashChanged.title') : t('error.save.title')}
            >
              {problem === 'cash-changed' ? t('error.cashChanged.body') : t('error.save.body')}
            </Banner>
          ) : null}
          <p>{t('till.expected', { amount: formatMinorUnits(totals.cashMinor, currency) })}</p>
          <Controller
            control={control}
            name="counted"
            render={({ field, fieldState }) => (
              <TextField
                label={t('till.counted')}
                required
                inputMode="decimal"
                autoComplete="off"
                name={field.name}
                value={field.value}
                onChange={field.onChange}
                onBlur={field.onBlur}
                hint={t('till.countedHint')}
                error={
                  !fieldState.error
                    ? undefined
                    : fieldState.error.type === 'too_big'
                      ? t('field.amountMax', {
                          amount: formatMinorUnits(NewDayClose.shape.countedCashMinor.maxValue ?? 0, currency),
                        })
                      : t('field.amount')
                }
              />
            )}
          />
          <div role="status">
            {counted !== null && counted >= 0 ? (
              <p>{`${t('till.difference')}: ${differenceText(t, counted - totals.cashMinor, currency)}`}</p>
            ) : null}
          </div>
          <Controller
            control={control}
            name="note"
            render={({ field }) => (
              <TextField
                label={t('till.note')}
                maxLength={NOTE_MAX}
                autoComplete="off"
                name={field.name}
                value={field.value}
                onChange={field.onChange}
                onBlur={field.onBlur}
              />
            )}
          />
          <p>{t('till.after')}</p>
        </form>
      )}
    </Dialog>
  )
}
