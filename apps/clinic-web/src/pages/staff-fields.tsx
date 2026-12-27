import { STAFF_ROLES } from '@vetora/contracts'
import { CheckboxGroup, TextField } from '@vetora/ui'
import { type Control, Controller, type FieldPath, type FieldValues } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

/** The two fields a new colleague and a changed one share (#102): what they are called, and their roles. */

type FieldProps<Fields extends FieldValues> = {
  control: Control<Fields, unknown, unknown & FieldValues>
  name: FieldPath<Fields>
}

export function StaffNameField<Fields extends FieldValues>({ control, name }: FieldProps<Fields>) {
  const { t } = useTranslation()
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <TextField
          label={t('staff.name')}
          required
          autoComplete="off"
          {...field}
          error={fieldState.error && t('field.staffName')}
        />
      )}
    />
  )
}

/** The roles; `ownRoles` when they are the manager's own, who does not take that role from themselves. */
export function StaffRolesField<Fields extends FieldValues>({
  control,
  name,
  ownRoles,
}: FieldProps<Fields> & { ownRoles?: boolean }) {
  const { t } = useTranslation()
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <CheckboxGroup
          label={t('staff.roles')}
          required
          options={STAFF_ROLES.map((role) => ({
            value: role,
            label: t(`role.${role}`),
            hint: role === 'manager' ? t('staff.managerHint') : undefined,
            disabled: role === 'manager' && ownRoles,
          }))}
          value={field.value}
          onChange={field.onChange}
          error={fieldState.error && t('field.roles')}
        />
      )}
    />
  )
}
