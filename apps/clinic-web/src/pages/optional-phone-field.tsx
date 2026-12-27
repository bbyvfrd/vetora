import { TextField } from '@vetora/ui'
import { type Control, Controller, type FieldPath, type FieldValues } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

type OptionalPhoneFieldProps<Fields extends FieldValues> = {
  control: Control<Fields, unknown, unknown & FieldValues>
  name: FieldPath<Fields>
}

/** The phone of the clinic or of a branch (#104), which may be left out. */
export function OptionalPhoneField<Fields extends FieldValues>({ control, name }: OptionalPhoneFieldProps<Fields>) {
  const { t } = useTranslation()
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <TextField
          label={t('client.phone')}
          type="tel"
          inputMode="tel"
          autoComplete="off"
          {...field}
          error={fieldState.error && t('field.phone')}
        />
      )}
    />
  )
}
