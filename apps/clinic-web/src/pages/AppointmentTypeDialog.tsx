import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AppointmentTypeChange, type Me, type ScheduleSetup } from '@vetora/contracts'
import { Banner, Button, Dialog, Switch, TextField, toast } from '@vetora/ui'
import { useId } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import type { z } from 'zod'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { scheduleKey } from '../api/schedule'
import { nameIn } from '../names'
import { stacked } from './stacked'
import { asTyped, typedNumber } from './typed-number'

type AppointmentTypeDialogProps = { me: Me; type: ScheduleSetup['types'][number]; onClose: () => void }

const TypeFields = AppointmentTypeChange.extend({
  durationMinutes: typedNumber.pipe(AppointmentTypeChange.shape.durationMinutes),
})

/** How long a type of appointment lasts, whether it takes a room (RS-2; a house call never does) and is offered (#80). */
export function AppointmentTypeDialog({ me, type, onClose }: AppointmentTypeDialogProps) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const { control, handleSubmit } = useForm<z.input<typeof TypeFields>, unknown, AppointmentTypeChange>({
    resolver: zodResolver(TypeFields),
    mode: 'onTouched',
    defaultValues: {
      durationMinutes: asTyped(type.durationMinutes),
      needsRoom: type.needsRoom,
      active: type.active,
    },
  })
  const save = useMutation({
    mutationFn: async (body: AppointmentTypeChange) => {
      const { response } = await api.PUT('/api/p/{practiceId}/schedule/types/{typeId}', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, typeId: type.id } },
        body,
      })
      if (!response.ok) throw new Error(`appointment type answered ${response.status}`)
    },
    onSuccess: () => {
      toast({ title: t('toast.schedule.type'), status: 'success' })
      onClose()
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: scheduleKey(me) }),
  })
  return (
    <Dialog
      open
      size="sm"
      title={nameIn(type.name, i18n.language)}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={save.isPending}>
            {t('action.save')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate style={stacked} onSubmit={handleSubmit((body) => save.mutate(body))}>
        {save.isError ? (
          <Banner status="danger" title={t('error.save.title')}>
            {t('error.save.body')}
          </Banner>
        ) : null}
        <Controller
          control={control}
          name="durationMinutes"
          render={({ field, fieldState }) => (
            <TextField
              label={t('schedule.durationMinutes')}
              required
              inputMode="numeric"
              autoComplete="off"
              {...field}
              error={fieldState.error ? t('field.duration') : undefined}
            />
          )}
        />
        {type.houseCall ? null : (
          <Controller
            control={control}
            name="needsRoom"
            render={({ field }) => (
              <Switch
                label={t('schedule.needsRoom')}
                name={field.name}
                checked={field.value}
                onChange={(event) => field.onChange(event.target.checked)}
              />
            )}
          />
        )}
        <Controller
          control={control}
          name="active"
          render={({ field }) => (
            <Switch
              label={t('schedule.offered')}
              hint={t('schedule.offeredHint')}
              name={field.name}
              checked={field.value}
              onChange={(event) => field.onChange(event.target.checked)}
            />
          )}
        />
      </form>
    </Dialog>
  )
}
