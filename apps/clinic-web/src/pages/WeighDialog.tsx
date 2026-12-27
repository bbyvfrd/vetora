import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type Me, NewWeight, type Queue } from '@vetora/contracts'
import { Button, Dialog, TextField, toast } from '@vetora/ui'
import { useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { scheduleKey } from '../api/schedule'
import { uuidv7 } from '../ids'
import { stacked } from './stacked'
import { settle, TurnProblem } from './turns'
import { typedNumber } from './typed-number'

type WeighDialogProps = { me: Me; arrival: Queue['arrivals'][number]; onClose: () => void }

/** The weight as typed, held to what the scales can show (PT-3's ranges aside). */
const WeightFields = z.object({
  weight: typedNumber
    .transform((value): z.input<typeof NewWeight> => ({ kind: 'weight', value, unit: 'kg' }))
    .pipe(NewWeight),
})

/** The weight taken while the patient waits (#81; spec #79, story 9): the visit that follows shows it as its own. */
export function WeighDialog({ me, arrival, onClose }: WeighDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const [observationId] = useState(uuidv7)
  const { control, handleSubmit } = useForm<z.input<typeof WeightFields>, unknown, z.output<typeof WeightFields>>({
    resolver: zodResolver(WeightFields),
    defaultValues: { weight: '' },
  })
  const record = useMutation({
    mutationFn: async (body: NewWeight) => {
      const { response } = await api.PUT('/api/p/{practiceId}/arrivals/{arrivalId}/weights/{observationId}', {
        params: {
          ...practiceParams(me),
          path: { practiceId: me.practice.id, arrivalId: arrival.id, observationId },
        },
        body,
      })
      settle(response, 'weight')
    },
    onSuccess: () => {
      toast({ title: t('toast.weight.recorded'), status: 'success' })
      onClose()
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: scheduleKey(me) }),
  })
  return (
    <Dialog
      open
      size="sm"
      title={`${t('queue.weigh')}: ${arrival.patient.name}`}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={record.isPending}>
            {t('action.save')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate style={stacked} onSubmit={handleSubmit(({ weight }) => record.mutate(weight))}>
        <TurnProblem error={record.error} />
        <Controller
          control={control}
          name="weight"
          render={({ field, fieldState }) => (
            <TextField
              label={`${t('visit.vital.weight')}, ${t('unit.kg')}`}
              required
              inputMode="decimal"
              autoComplete="off"
              {...field}
              error={fieldState.error ? t('field.weight') : undefined}
            />
          )}
        />
      </form>
    </Dialog>
  )
}
