import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type Me, NewRoom, ROOM_NAME_MAX, type ScheduleSetup } from '@vetora/contracts'
import { Banner, Button, Dialog, Switch, TextField, toast } from '@vetora/ui'
import { useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { refusalsOf } from '../api/refusals'
import { scheduleKey } from '../api/schedule'
import { uuidv7 } from '../ids'
import { stacked } from './stacked'

type RoomDialogProps = {
  me: Me
  /** The room to change, or null for a new one. */
  room: ScheduleSetup['rooms'][number] | null
  onClose: () => void
}

/** A room of this branch (#80): its name, and whether it is still booked. Saving it again with the same id changes nothing. */
export function RoomDialog({ me, room, onClose }: RoomDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const [roomId] = useState(() => room?.id ?? uuidv7())
  const { control, handleSubmit, setError } = useForm<NewRoom>({
    resolver: zodResolver(NewRoom),
    mode: 'onTouched',
    defaultValues: { name: room?.name ?? '', active: room?.active ?? true },
  })
  const save = useMutation({
    /** Whether it was saved: another room may have the name, which is said beside it. */
    mutationFn: async (body: NewRoom): Promise<boolean> => {
      const { error, response } = await api.PUT('/api/p/{practiceId}/schedule/rooms/{roomId}', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, roomId } },
        body,
      })
      if (response.ok) return true
      if (refusalsOf(error).some(({ code }) => code === 'name_taken')) return false
      throw new Error(`room answered ${response.status}`)
    },
    onSuccess: (saved) => {
      if (!saved) return setError('name', { type: 'taken' }, { shouldFocus: true })
      toast({ title: t('toast.schedule.room'), status: 'success' })
      onClose()
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: scheduleKey(me) }),
  })
  return (
    <Dialog
      open
      size="sm"
      title={room ? `${t('appointment.room')}: ${room.name}` : t('schedule.addRoom')}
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
          name="name"
          render={({ field, fieldState }) => (
            <TextField
              label={t('schedule.roomName')}
              required
              maxLength={ROOM_NAME_MAX}
              autoComplete="off"
              {...field}
              error={
                fieldState.error && t(fieldState.error.type === 'taken' ? 'field.roomNameTaken' : 'field.roomName')
              }
            />
          )}
        />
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
