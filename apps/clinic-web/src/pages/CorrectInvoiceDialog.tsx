import { zodResolver } from '@hookform/resolvers/zod'
import { type Invoice, InvoiceCorrection } from '@vetora/contracts'
import { Button, Dialog, formatMinorUnits, TextField } from '@vetora/ui'
import { type ReactNode, useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { uuidv7 } from '../ids'
import { stacked } from './stacked'

/**
 * Correct invoice (#63; spec #59, story 13; ADR 0012): what will happen, said before it does, and why, which is kept
 * with the void invoice. The draft opens in the card once it is confirmed.
 */

const fields = InvoiceCorrection.pick({ reason: true })

type CorrectInvoiceDialogProps = {
  /** The issued invoice. */
  invoice: Invoice & { number: string }
  onClose: () => void
  /** Correct it into the draft of this id. Whether it went through. */
  onCorrect: (correction: InvoiceCorrection) => Promise<boolean>
  /** Why the last try did not go through. */
  problem?: ReactNode
}

export function CorrectInvoiceDialog({ invoice, onClose, onCorrect, problem }: CorrectInvoiceDialogProps) {
  const { t } = useTranslation()
  const formId = useId()
  // The draft's id, made once, so a retry changes nothing.
  const [id] = useState(uuidv7)
  const { control, handleSubmit, formState } = useForm({
    resolver: zodResolver(fields),
    mode: 'onTouched',
    defaultValues: { reason: '' },
  })
  return (
    <Dialog
      open
      size="sm"
      title={t('correction.open')}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={formState.isSubmitting}>
            {t('correction.open')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        style={stacked}
        onSubmit={handleSubmit(async ({ reason }) => {
          if (await onCorrect({ id, reason })) onClose()
        })}
      >
        {problem}
        <div>
          <p>{t('correction.explain', { number: invoice.number })}</p>
          {invoice.paidMinor > 0 ? (
            <p>{t('correction.paid', { amount: formatMinorUnits(invoice.paidMinor, invoice.currency) })}</p>
          ) : null}
          {invoice.lines.some(({ kind }) => kind === 'sale') ? <p>{t('correction.products')}</p> : null}
          {invoice.lines.some(({ actId }) => actId !== null) ? <p>{t('correction.medicines')}</p> : null}
        </div>
        <Controller
          control={control}
          name="reason"
          render={({ field, fieldState }) => (
            <TextField
              label={t('correction.reason')}
              required
              maxLength={fields.shape.reason.maxLength ?? undefined}
              name={field.name}
              value={field.value}
              onChange={field.onChange}
              onBlur={field.onBlur}
              error={fieldState.error ? t('field.reason') : undefined}
            />
          )}
        />
      </form>
    </Dialog>
  )
}
