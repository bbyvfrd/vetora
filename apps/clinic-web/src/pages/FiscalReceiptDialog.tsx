import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import { type FiscalReceipt, type Me, NewFiscalReceipt } from '@vetora/contracts'
import { Banner, Button, Dialog, TextField, toast } from '@vetora/ui'
import { useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { clientAccountQuery } from '../api/accounts'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { uuidv7 } from '../ids'

/**
 * A payment's fiscal receipt number (#62; spec #59, story 11; BL-4): typed from the clinic's own cash register, or
 * corrected against the one that stands, which the API keeps. Someone else's number since then is said, and shown.
 */

const fields = NewFiscalReceipt.pick({ number: true })

type FiscalReceiptDialogProps = {
  me: Me
  clientId: string
  paymentId: string
  /** The number recorded now, if any. */
  standing: FiscalReceipt | null
  onClose: () => void
}

export function FiscalReceiptDialog({ me, clientId, paymentId, standing, onClose }: FiscalReceiptDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  // One id for each number typed: a retry of the same number changes nothing, another number is another receipt.
  const [sent, setSent] = useState<{ number: string; id: string }>()
  const [problem, setProblem] = useState<'save' | 'changed'>()
  const { control, handleSubmit, formState } = useForm({
    resolver: zodResolver(fields),
    mode: 'onTouched',
    defaultValues: { number: standing?.number ?? '' },
  })
  const title = standing ? t('receipt.correct') : t('receipt.add')
  const refresh = () => queryClient.invalidateQueries({ queryKey: clientAccountQuery(me, clientId).queryKey })

  const record = handleSubmit(async ({ number }) => {
    setProblem(undefined)
    if (number === standing?.number) return onClose()
    const id = sent?.number === number ? sent.id : uuidv7()
    setSent({ number, id })
    try {
      const { data, response } = await api.PUT('/api/p/{practiceId}/payments/{paymentId}/fiscal-receipts/{receiptId}', {
        params: {
          header: practiceParams(me).header,
          path: { practiceId: me.practice.id, paymentId, receiptId: id },
        },
        body: { number, replacesId: standing?.id ?? null },
      })
      if (response.status === 409) {
        void refresh()
        return setProblem('changed')
      }
      if (!data) return setProblem('save')
      toast({ title: t('toast.receipt.recorded'), status: 'success' })
      void refresh()
      onClose()
    } catch {
      setProblem('save')
    }
  })

  return (
    <Dialog
      open
      size="sm"
      title={title}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={onClose}>{problem === 'changed' ? t('action.close') : t('action.cancel')}</Button>
          {problem === 'changed' ? null : (
            <Button variant="primary" type="submit" form={formId} loading={formState.isSubmitting}>
              {t('action.save')}
            </Button>
          )}
        </>
      }
    >
      <form id={formId} noValidate onSubmit={record}>
        {problem === 'changed' ? (
          <Banner status="danger" title={t('error.receiptChanged.title')}>
            {t('error.receiptChanged.body')}
          </Banner>
        ) : (
          <>
            {problem === 'save' ? (
              <Banner status="danger" title={t('error.save.title')}>
                {t('error.save.body')}
              </Banner>
            ) : null}
            <Controller
              control={control}
              name="number"
              render={({ field, fieldState }) => (
                <TextField
                  label={t('receipt.number')}
                  required
                  maxLength={40}
                  autoComplete="off"
                  name={field.name}
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  error={fieldState.error ? t('field.receiptNumber') : undefined}
                />
              )}
            />
          </>
        )}
      </form>
    </Dialog>
  )
}
