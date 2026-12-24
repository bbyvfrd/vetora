import { zodResolver } from '@hookform/resolvers/zod'
import { PrescriptionCancel } from '@vetora/contracts'
import { Button, Dialog, TextArea } from '@vetora/ui'
import { type ReactNode, useId } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

/**
 * Cancel prescription (#43; story 36): asks for the reason an issued prescription is withdrawn, which the record keeps
 * with it. Without one the field says so and nothing is sent. A refused one stays open, saying why, with what was typed.
 */

type CancelPrescriptionDialogProps = {
  onClose: () => void
  /** Withdraw it with the reason. Whether it went through. */
  onCancel: (reason: string) => Promise<boolean>
  /** Why the last try did not go through. */
  problem?: ReactNode
}

export function CancelPrescriptionDialog({ onClose, onCancel, problem }: CancelPrescriptionDialogProps) {
  const { t } = useTranslation()
  const formId = useId()
  const { control, handleSubmit, formState } = useForm<PrescriptionCancel>({
    resolver: zodResolver(PrescriptionCancel),
    mode: 'onTouched',
    defaultValues: { reason: '' },
  })

  return (
    <Dialog
      open
      size="sm"
      title={t('confirm.prescriptionCancel.title')}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={onClose}>{t('confirm.prescriptionCancel.back')}</Button>
          <Button variant="danger" type="submit" form={formId} loading={formState.isSubmitting}>
            {t('confirm.prescriptionCancel.button')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        onSubmit={handleSubmit(async ({ reason }) => {
          if (await onCancel(reason)) onClose()
        })}
      >
        {problem}
        <p>{t('confirm.prescriptionCancel.body')}</p>
        <Controller
          control={control}
          name="reason"
          render={({ field, fieldState }) => (
            <TextArea
              label={t('prescription.cancelReason')}
              required
              rows={2}
              maxLength={PrescriptionCancel.shape.reason.maxLength ?? undefined}
              name={field.name}
              value={field.value}
              onChange={field.onChange}
              onBlur={field.onBlur}
              error={fieldState.error ? t('field.cancelReason') : undefined}
            />
          )}
        />
      </form>
    </Dialog>
  )
}
