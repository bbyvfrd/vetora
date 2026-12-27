import { TimePicker, type TimePickerProps } from '@vetora/ui'
import { useEffect, useId, useState } from 'react'
import type { ControllerRenderProps } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

/** What the form holds while what is typed is not a time: no time at all, so a schema of times refuses it. */
const NOT_A_TIME = 'not a time'

type TimeFieldProps = Pick<TimePickerProps, 'label' | 'required' | 'hint' | 'error'> & {
  /** The form's field, `HH:MM` or '' for none. */
  field: Pick<ControllerRenderProps, 'name' | 'value' | 'onChange' | 'ref'>
}

/** A time bound to a form, which is told when what is typed is not one, as DateField does of a date. */
export function TimeField({ field, error, ...props }: TimeFieldProps) {
  const { t } = useTranslation()
  const [last, setLast] = useState('')
  const id = useId()
  // The picker takes no ref: the form, focusing its first wrong field, is given a way to this one.
  const { ref } = field
  useEffect(() => ref({ focus: () => document.getElementById(id)?.focus() }), [ref, id])
  const held = typeof field.value === 'string' ? field.value : ''
  const time = held === NOT_A_TIME ? last : held
  return (
    <TimePicker
      {...props}
      id={id}
      name={field.name}
      value={time}
      onChange={field.onChange}
      onValidityChange={(valid) => {
        if (!valid) setLast(time)
        field.onChange(valid ? time : NOT_A_TIME)
      }}
      error={held === NOT_A_TIME ? undefined : error}
      invalidMessage={t('field.time')}
    />
  )
}
