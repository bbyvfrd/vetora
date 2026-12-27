import { CalendarDay, type PatientPreventive, proposedNextDate, type ScheduledGiving } from '@vetora/contracts'
import { Select } from '@vetora/ui'
import { useEffect } from 'react'
import { Controller, useFormContext } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { nameIn } from '../names'
import { dayAfter } from '../time'
import { DateField } from './date-field'

/**
 * What a vaccination, a deworming or a parasite treatment is recorded with, wherever it was given (#91, #92; PT-3): a
 * protocol of the patient's species, and when the next one is due, which the protocol proposes and the vet settles.
 * For a form that has both fields, under React Hook Form's FormProvider.
 */

type Protocols = PatientPreventive['protocols']

/** Both blank for nothing on a schedule; no next date for the last one. */
export const ScheduleValues = z.object({ protocolId: z.string(), nextDueOn: z.literal('').or(CalendarDay) })
export type ScheduleValues = z.infer<typeof ScheduleValues>

/** What the API is told, or nothing when the form names no protocol. */
export const scheduleOf = ({ protocolId, nextDueOn }: ScheduleValues): ScheduledGiving | undefined =>
  protocolId ? { protocolId, nextDueOn: nextDueOn || null } : undefined

/** When a protocol proposes the next one after one given on a day; blank with no protocol or no day. */
export function proposedFor(protocols: Protocols, protocolId: string, birthDate: string | null, givenOn: string) {
  const protocol = protocols.find((item) => item.id === protocolId)
  if (!protocol || !CalendarDay.safeParse(givenOn).success) return ''
  return proposedNextDate(protocol.interval, birthDate, givenOn)
}

type ScheduleFieldsProps = {
  protocols: Protocols
  birthDate: string | null
  /** The day it was given, `YYYY-MM-DD`; anything else while it is not known. */
  givenOn: string
  required?: boolean
}

export function ScheduleFields({ protocols, birthDate, givenOn, required }: ScheduleFieldsProps) {
  const { t, i18n } = useTranslation()
  const { control, setValue, watch } = useFormContext<ScheduleValues>()
  // One nobody can choose any more, taken out of use meanwhile, is not kept chosen.
  const chosen = watch('protocolId')
  const gone = chosen !== '' && !protocols.some(({ id }) => id === chosen)
  useEffect(() => {
    if (!gone) return
    setValue('protocolId', '')
    setValue('nextDueOn', '')
  }, [gone, setValue])
  return (
    <>
      <Controller
        control={control}
        name="protocolId"
        render={({ field, fieldState }) => (
          <Select
            label={t('preventive.protocol')}
            required={required}
            placeholder={t(required ? 'action.select' : 'preventive.none')}
            options={protocols.map(({ id, name }) => ({ value: id, label: nameIn(name, i18n.language) }))}
            {...field}
            onChange={(event) => {
              field.onChange(event)
              const next = proposedFor(protocols, event.target.value, birthDate, givenOn)
              setValue('nextDueOn', next, { shouldValidate: true })
            }}
            error={fieldState.error && t('field.protocol')}
          />
        )}
      />
      {chosen ? (
        <Controller
          control={control}
          name="nextDueOn"
          render={({ field, fieldState }) => (
            <DateField
              label={t('preventive.nextDue')}
              hint={t('preventive.nextDueHint')}
              field={field}
              min={CalendarDay.safeParse(givenOn).success ? dayAfter(givenOn) : undefined}
              rangeMessage={t('field.nextDue')}
              error={fieldState.error && t('field.nextDue')}
            />
          )}
        />
      ) : null}
    </>
  )
}
