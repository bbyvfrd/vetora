import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation } from '@tanstack/react-query'
import { PasswordChange } from '@vetora/contracts'
import { Banner, TextField } from '@vetora/ui'
import { Controller, type FieldPath, type FieldValues, type UseFormReturn, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'

/**
 * A person's own password, typed again before their login changes, and the form that replaces it (#101): on the
 * profile, and before everything else when the manager made the one they have (ADR 0020).
 */

/** Why the present password was refused, as the field under it says. */
const passwordRefusals = { wrongPassword: 'field.wrongPassword', triesOver: 'field.triesOver' } as const
export type PasswordRefusal = keyof typeof passwordRefusals

/** Whether a request that carried the person's password went through, or why the password did not. */
export function passwordAnswer(response: Response): 'done' | PasswordRefusal {
  if (response.ok) return 'done'
  if (response.status === 403) return 'wrongPassword'
  if (response.status === 429) return 'triesOver'
  throw new Error(`the login answered ${response.status}`)
}

/** The change did not go through, for no reason a field could say. */
export function NotSaved() {
  const { t } = useTranslation()
  return (
    <Banner status="danger" title={t('error.save.title')}>
      {t('error.save.body')}
    </Banner>
  )
}

/** The field for the password the person has now. */
export function OwnPasswordField<Fields extends FieldValues>({
  form,
  name,
  label,
}: {
  form: UseFormReturn<Fields>
  name: FieldPath<Fields>
  label: string
}) {
  const { t } = useTranslation()
  return (
    <Controller
      control={form.control}
      name={name}
      render={({ field, fieldState: { error } }) => (
        <TextField
          label={label}
          type="password"
          required
          autoComplete="current-password"
          {...field}
          error={error && t(passwordRefusals[error.type as PasswordRefusal] ?? 'field.password')}
        />
      )}
    />
  )
}

const Fields = PasswordChange.safeExtend({ repeated: z.string() }).refine(
  ({ password, repeated }) => password === repeated,
  { path: ['repeated'], params: { repeated: true } },
)
type Fields = z.infer<typeof Fields>

/** The form's state and its save; `onChanged` once the password is the new one. */
export function usePasswordForm(onChanged: () => void) {
  const form = useForm<Fields>({
    resolver: zodResolver(Fields),
    mode: 'onTouched',
    defaultValues: { current: '', password: '', repeated: '' },
  })
  const save = useMutation({
    mutationFn: async ({ current, password }: Fields) =>
      passwordAnswer((await api.PUT('/api/me/password', { body: { current, password } })).response),
    onSuccess: (answer) => {
      if (answer === 'done') return onChanged()
      form.setError('current', { type: answer }, { shouldFocus: true })
    },
  })
  return { form, save, submit: form.handleSubmit((fields) => save.mutate(fields)) }
}

/** Its three fields. */
export function PasswordFields({ form, save }: Pick<ReturnType<typeof usePasswordForm>, 'form' | 'save'>) {
  const { t } = useTranslation()
  return (
    <>
      {save.isError ? <NotSaved /> : null}
      <OwnPasswordField form={form} name="current" label={t('own.currentPassword')} />
      <Controller
        control={form.control}
        name="password"
        render={({ field, fieldState }) => (
          <TextField
            label={t('own.newPassword')}
            hint={t('own.newPasswordHint')}
            type="password"
            required
            autoComplete="new-password"
            {...field}
            error={
              fieldState.error &&
              t(fieldState.error.message === 'samePassword' ? 'field.samePassword' : 'field.newPassword')
            }
          />
        )}
      />
      <Controller
        control={form.control}
        name="repeated"
        render={({ field, fieldState }) => (
          <TextField
            label={t('own.repeatPassword')}
            type="password"
            required
            autoComplete="new-password"
            {...field}
            error={fieldState.error && t('field.repeatPassword')}
          />
        )}
      />
    </>
  )
}
