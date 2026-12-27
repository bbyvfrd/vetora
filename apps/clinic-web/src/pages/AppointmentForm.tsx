import { zodResolver } from '@hookform/resolvers/zod'
import {
  APPOINTMENT_REFUSALS,
  APPOINTMENT_TEXT_MAX,
  AppointmentPlan,
  type AppointmentRefusal,
  type Me,
  type ScheduleSetup,
  TimeOfDay,
} from '@vetora/contracts'
import { FormSection, Select, TextArea, TextField } from '@vetora/ui'
import type { TFunction } from 'i18next'
import { useState } from 'react'
import { Controller, type FieldError, useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { refusalsOf } from '../api/refusals'
import { nameIn } from '../names'
import { practiceToday } from '../time'
import { ChangeProblem, isDeceased, type Problem } from './changes'
import { DateField } from './date-field'
import { stacked } from './stacked'
import { TimeField } from './time-field'

/** The plan as its fields hold it: no room chosen is a blank, which books the first free one. */
const PlanFields = AppointmentPlan.extend({
  roomId: z.preprocess((value) => (value === '' ? null : value), AppointmentPlan.shape.roomId),
})
type PlanInput = z.input<typeof PlanFields>
type PlanField = keyof AppointmentPlan

type AppointmentFormProps = {
  me: Me
  id: string
  setup: ScheduleSetup
  /** What the fields start with; an appointment's own type and room are offered though no longer in use. */
  defaults: AppointmentPlan
  save: (plan: AppointmentPlan) => Promise<{ error?: unknown; response: Response }>
  onSaved: (plan: AppointmentPlan) => void
  /** The id is an appointment already, booked otherwise: an earlier try went through, its answer lost. */
  onTaken?: () => void
  /** Read the appointment as it now stands, when a colleague changed it meanwhile. */
  onReload?: () => void
}

const isRefusal = (code: string | undefined): code is AppointmentRefusal =>
  APPOINTMENT_REFUSALS.some((refusal) => refusal === code)

/** Why a field was refused, by the form or by the API, in words. */
function problemOf(t: TFunction, name: PlanField, error: Pick<FieldError, 'type'> | undefined): string | undefined {
  if (!error) return undefined
  switch (error.type as AppointmentRefusal) {
    case 'taken':
      return t(name === 'roomId' ? 'field.roomTaken' : 'field.vetTaken')
    case 'none_free':
      return t('field.noFreeRoom')
    case 'past':
      return t('field.dayPast')
    case 'not_offered':
      return t('field.notOffered')
  }
  switch (name) {
    case 'typeId':
      return t('field.appointmentType')
    case 'veterinarianId':
      return t('field.vet')
    case 'time':
      return t('field.time')
    default:
      return t('field.required')
  }
}

/** The time an appointment ends, on the clock. */
function endOf(time: string, minutes: number): string {
  const end = Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) + minutes
  return [Math.floor(end / 60) % 24, end % 60].map((part) => String(part).padStart(2, '0')).join(':')
}

/**
 * What an appointment is, booked or rescheduled (#80; spec #79, stories 1 to 3): the type, which sets its length and
 * whether it takes a room (RS-2), the vet, the day and time, the reason and notes. A vet or a room that is taken is
 * said beside its field (RS-1).
 */
export function AppointmentForm({ me, id, setup, defaults, save, onSaved, onTaken, onReload }: AppointmentFormProps) {
  const { t, i18n } = useTranslation()
  const [problem, setProblem] = useState<Problem>()
  const { control, handleSubmit, setError } = useForm<PlanInput, unknown, AppointmentPlan>({
    resolver: zodResolver(PlanFields),
    mode: 'onTouched',
    defaultValues: { ...defaults, roomId: defaults.roomId ?? '' },
  })
  const [typeId, time] = useWatch({ control, name: ['typeId', 'time'] })
  const type = setup.types.find((item) => item.id === typeId)
  const rooms = setup.rooms.filter((room) => room.active || room.id === defaults.roomId)

  const submit = handleSubmit(async (plan) => {
    setProblem(undefined)
    try {
      const { error, response } = await save(type?.needsRoom ? plan : { ...plan, roomId: null })
      if (response.ok) return onSaved(plan)
      const refused = refusalsOf(error).filter(({ code }) => isRefusal(code))
      for (const { path, code } of refused) setError(path[0] as PlanField, { type: code }, { shouldFocus: true })
      if (refused.length > 0) return
      if (isDeceased(error)) setProblem('deceased')
      else if (refusalsOf(error).some(({ path }) => path[0] === 'dueItemId')) setProblem('dueBooked')
      else if (onTaken && response.status === 409) onTaken()
      else setProblem(onReload && [409, 412].includes(response.status) ? 'conflict' : 'save')
    } catch {
      setProblem('save')
    }
  })

  return (
    <form id={id} noValidate style={stacked} onSubmit={submit}>
      <ChangeProblem problem={problem} onReload={() => onReload?.()} />
      <FormSection title={t('appointment.title')}>
        <Controller
          control={control}
          name="typeId"
          render={({ field, fieldState }) => (
            <Select
              label={t('appointment.type')}
              required
              {...field}
              placeholder={t('action.select')}
              options={setup.types
                .filter((item) => item.active || item.id === defaults.typeId)
                .map((item) => ({ value: item.id, label: nameIn(item.name, i18n.language) }))}
              error={problemOf(t, 'typeId', fieldState.error)}
            />
          )}
        />
        <Controller
          control={control}
          name="veterinarianId"
          render={({ field, fieldState }) => (
            <Select
              label={t('appointment.vet')}
              required
              {...field}
              placeholder={t('action.select')}
              options={setup.veterinarians.map((vet) => ({ value: vet.id, label: vet.displayName }))}
              error={problemOf(t, 'veterinarianId', fieldState.error)}
            />
          )}
        />
        <Controller
          control={control}
          name="day"
          render={({ field, fieldState }) => (
            <DateField
              label={t('appointment.date')}
              required
              field={field}
              min={practiceToday(me.practice.timeZone)}
              rangeMessage={t('field.dayPast')}
              error={problemOf(t, 'day', fieldState.error)}
            />
          )}
        />
        <Controller
          control={control}
          name="time"
          render={({ field, fieldState }) => (
            <TimeField
              label={t('appointment.time')}
              required
              field={field}
              hint={
                type && TimeOfDay.safeParse(time).success
                  ? t('appointment.endsAt', { time: endOf(time, type.durationMinutes) })
                  : undefined
              }
              error={problemOf(t, 'time', fieldState.error)}
            />
          )}
        />
        {type?.needsRoom ? (
          <Controller
            control={control}
            name="roomId"
            render={({ field, fieldState }) => (
              <Select
                label={t('appointment.room')}
                {...field}
                value={typeof field.value === 'string' ? field.value : ''}
                options={[
                  { value: '', label: t('appointment.anyRoom') },
                  ...rooms.map((room) => ({ value: room.id, label: room.name })),
                ]}
                error={problemOf(t, 'roomId', fieldState.error)}
              />
            )}
          />
        ) : null}
        <Controller
          control={control}
          name="reason"
          render={({ field }) => (
            <TextField
              className="vt-span-all"
              label={t('visit.section.reasonForVisit')}
              maxLength={APPOINTMENT_TEXT_MAX}
              autoComplete="off"
              {...field}
            />
          )}
        />
        <Controller
          control={control}
          name="notes"
          render={({ field }) => (
            <TextArea
              className="vt-span-all"
              label={t('appointment.notes')}
              hint={t('appointment.notesHint')}
              rows={2}
              maxLength={APPOINTMENT_TEXT_MAX}
              {...field}
            />
          )}
        />
      </FormSection>
    </form>
  )
}
