import { zodResolver } from '@hookform/resolvers/zod'
import {
  NewPreventiveRecord,
  PASSPORT_BATCH_MAX,
  PASSPORT_PRODUCT_MAX,
  type PatientPreventive,
} from '@vetora/contracts'
import { Button, Dialog, TextField } from '@vetora/ui'
import { type ReactNode, useId, useState } from 'react'
import { Controller, FormProvider, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import type { z } from 'zod'
import { uuidv7 } from '../ids'
import { DateField } from './date-field'
import { proposedFor, ScheduleFields, ScheduleValues } from './schedule-fields'
import { stacked } from './stacked'

type ElsewhereDialogProps = {
  protocols: PatientPreventive['protocols']
  birthDate: string | null
  /** The practice's day. */
  today: string
  /** Why the last try was not saved, its button calling what it is given too. */
  failed: (onReload: () => void) => ReactNode
  sending: boolean
  /** Save it under the id made with the dialog, so a second try writes it once. */
  onSave: (id: string, record: NewPreventiveRecord) => Promise<void>
  onClose: () => void
}

const { product, batchNumber, givenOn } = NewPreventiveRecord.shape
const Fields = ScheduleValues.extend({
  protocolId: NewPreventiveRecord.shape.protocolId,
  product,
  batchNumber,
  givenOn,
})
  // The rest of the contract's rule is the picker's, whose first day is the one after.
  .refine(({ givenOn, nextDueOn }) => nextDueOn === '' || nextDueOn > givenOn, { path: ['nextDueOn'] })
type Fields = z.infer<typeof Fields>

/** What the patient was given at another clinic or by its owner, copied from the passport (#92; ADR 0017). */
export function ElsewhereDialog({
  protocols,
  birthDate,
  today,
  failed,
  sending,
  onSave,
  onClose,
}: ElsewhereDialogProps) {
  const { t } = useTranslation()
  const formId = useId()
  const [id, setId] = useState(uuidv7)
  const form = useForm<Fields>({
    resolver: zodResolver(Fields),
    mode: 'onTouched',
    defaultValues: { protocolId: '', givenOn: '', nextDueOn: '', product: '', batchNumber: '' },
  })
  const { control, formState, getValues, handleSubmit, setValue, watch } = form
  return (
    <Dialog
      open
      title={t('preventive.add')}
      onClose={onClose}
      closeLabel={t('action.close')}
      dismissible={!formState.isDirty}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={sending}>
            {t('action.save')}
          </Button>
        </>
      }
    >
      <FormProvider {...form}>
        <form
          id={formId}
          noValidate
          style={stacked}
          onSubmit={handleSubmit(({ nextDueOn, ...record }) => onSave(id, { ...record, nextDueOn: nextDueOn || null }))}
        >
          {failed(() => setId(uuidv7()))}
          <Controller
            control={control}
            name="givenOn"
            render={({ field, fieldState }) => (
              <DateField
                label={t('preventive.givenOn')}
                required
                field={{
                  ...field,
                  onChange: (day: string) => {
                    field.onChange(day)
                    // Another day proposes another next one.
                    setValue('nextDueOn', proposedFor(protocols, getValues('protocolId'), birthDate, day))
                  },
                }}
                min={birthDate ?? undefined}
                max={today}
                rangeMessage={t(birthDate ? 'field.givenBetween' : 'field.givenOn')}
                error={fieldState.error && t('field.required')}
              />
            )}
          />
          <ScheduleFields protocols={protocols} birthDate={birthDate} givenOn={watch('givenOn')} required />
          <Controller
            control={control}
            name="product"
            render={({ field }) => (
              <TextField
                label={t('preventive.product')}
                hint={t('preventive.passportHint')}
                autoComplete="off"
                maxLength={PASSPORT_PRODUCT_MAX}
                {...field}
              />
            )}
          />
          <Controller
            control={control}
            name="batchNumber"
            render={({ field }) => (
              <TextField label={t('batch.label')} autoComplete="off" maxLength={PASSPORT_BATCH_MAX} {...field} />
            )}
          />
        </form>
      </FormProvider>
    </Dialog>
  )
}
