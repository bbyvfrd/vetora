import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type Me, OwnPasswordCheck, PinChange } from '@vetora/contracts'
import { Button, Dialog, TextField, toast } from '@vetora/ui'
import { type ReactNode, useId } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { meQuery } from '../session'
import { NotSaved, OwnPasswordField, PasswordFields, passwordAnswer, usePasswordForm } from './own-password'
import { stacked } from './stacked'

/** The profile's dialogs about a person's own login (#101, #103): their password, and their PIN set or removed. */

type FormDialogProps = {
  title: string
  /** What the button that saves says: Save, unless it takes something away. */
  save?: string
  busy: boolean
  onSubmit: (event: React.FormEvent) => void
  onClose: () => void
  children: ReactNode
}

function FormDialog({ title, save, busy, onSubmit, onClose, children }: FormDialogProps) {
  const { t } = useTranslation()
  const formId = useId()
  return (
    <Dialog
      open
      size="sm"
      title={title}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={busy}>
            {save ?? t('action.save')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate style={stacked} onSubmit={onSubmit}>
        {children}
      </form>
    </Dialog>
  )
}

export function PasswordDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const { form, save, submit } = usePasswordForm(() => {
    toast({ title: t('toast.passwordChanged'), status: 'success' })
    onClose()
  })
  return (
    <FormDialog
      title={t('own.changePassword')}
      busy={save.isPending}
      onSubmit={(event) => void submit(event)}
      onClose={onClose}
    >
      <PasswordFields form={form} save={save} />
    </FormDialog>
  )
}

export function PinDialog({ me, onClose }: { me: Me; onClose: () => void }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const form = useForm<PinChange>({
    resolver: zodResolver(PinChange),
    mode: 'onTouched',
    defaultValues: { password: '', pin: '' },
  })
  const save = useMutation({
    mutationFn: async (body: PinChange) => passwordAnswer((await api.PUT('/api/me/pin', { body })).response),
    onSuccess: async (answer) => {
      if (answer !== 'done') return form.setError('password', { type: answer }, { shouldFocus: true })
      await queryClient.invalidateQueries({ queryKey: meQuery.queryKey })
      toast({ title: t('toast.pinSet'), status: 'success' })
      onClose()
    },
  })
  return (
    <FormDialog
      title={t(me.hasPin ? 'own.changePin' : 'own.setPin')}
      busy={save.isPending}
      onSubmit={form.handleSubmit((body) => save.mutate(body))}
      onClose={onClose}
    >
      {save.isError ? <NotSaved /> : null}
      <OwnPasswordField form={form} name="password" label={t('own.currentPassword')} />
      <Controller
        control={form.control}
        name="pin"
        render={({ field, fieldState: { error } }) => (
          <TextField
            label={t('own.newPin')}
            hint={t('own.pinRules')}
            type="password"
            inputMode="numeric"
            required
            autoComplete="off"
            {...field}
            error={error && t(error.message === 'obviousPin' ? 'field.obviousPin' : 'field.pin')}
          />
        )}
      />
    </FormDialog>
  )
}

export function RemovePinDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const form = useForm<OwnPasswordCheck>({ resolver: zodResolver(OwnPasswordCheck), defaultValues: { password: '' } })
  const remove = useMutation({
    mutationFn: async (body: OwnPasswordCheck) =>
      passwordAnswer((await api.POST('/api/me/pin/remove', { body })).response),
    onSuccess: async (answer) => {
      if (answer !== 'done') return form.setError('password', { type: answer }, { shouldFocus: true })
      await queryClient.invalidateQueries({ queryKey: meQuery.queryKey })
      toast({ title: t('toast.pinRemoved'), status: 'success' })
      onClose()
    },
  })
  return (
    <FormDialog
      title={t('own.removePin')}
      save={t('own.removePin')}
      busy={remove.isPending}
      onSubmit={form.handleSubmit((body) => remove.mutate(body))}
      onClose={onClose}
    >
      {remove.isError ? <NotSaved /> : null}
      <OwnPasswordField form={form} name="password" label={t('own.currentPassword')} />
    </FormDialog>
  )
}
