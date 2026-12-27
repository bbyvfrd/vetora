import { DatePicker, type DatePickerProps } from '@vetora/ui'
import type { TFunction } from 'i18next'
import { useEffect, useId, useState } from 'react'
import type { ControllerRenderProps } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

/** The calendar's four words, for every date field. */
export const calendarLabels = (t: TFunction) => ({
  open: t('calendar.open'),
  previousMonth: t('calendar.previousMonth'),
  nextMonth: t('calendar.nextMonth'),
  today: t('calendar.today'),
})

/** What the form holds while what is typed is not a date: no day at all, so a schema of days refuses it. */
const NOT_A_DATE = 'not a date'

type DateFieldProps = Pick<
  DatePickerProps,
  'label' | 'required' | 'hint' | 'min' | 'max' | 'rangeMessage' | 'error'
> & {
  /** The form's field, `YYYY-MM-DD` or '' for none. */
  field: Pick<ControllerRenderProps, 'name' | 'value' | 'onChange' | 'ref'>
}

/**
 * A date bound to a form. The picker keeps its last good day while the typed text is not one it can take, so the form
 * is told that it has none: otherwise it would be saved without the day, or with the one before, and nobody told.
 */
export function DateField({ field, error, ...props }: DateFieldProps) {
  const { t } = useTranslation()
  const [last, setLast] = useState('')
  const id = useId()
  // The picker takes no ref: the form, focusing its first wrong field, is given a way to this one.
  const { ref } = field
  useEffect(() => ref({ focus: () => document.getElementById(id)?.focus() }), [ref, id])
  const held = typeof field.value === 'string' ? field.value : ''
  const day = held === NOT_A_DATE ? last : held
  return (
    <DatePicker
      {...props}
      id={id}
      name={field.name}
      value={day}
      onChange={field.onChange}
      onValidityChange={(valid) => {
        if (!valid) setLast(day)
        field.onChange(valid ? day : NOT_A_DATE)
      }}
      // Which of the two is wrong with the typed text is the picker's to say.
      error={held === NOT_A_DATE ? undefined : error}
      labels={calendarLabels(t)}
      invalidMessage={t('field.date', { example: t('field.dateExample') })}
    />
  )
}
