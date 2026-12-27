import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type Me, NewStaffMember } from '@vetora/contracts'
import { Banner, Button, Dialog, TextField } from '@vetora/ui'
import { useId, useRef } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import type { z } from 'zod'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { titleOf } from '../api/refusals'
import { settingsKey } from '../api/settings'
import { uuidv7 } from '../ids'
import type { MadePassword } from './StaffPage'
import { stacked } from './stacked'
import { StaffNameField, StaffRolesField } from './staff-fields'

type NewStaffDialogProps = { me: Me; onClose: () => void; onMade: (made: MadePassword) => void }

/** Add a colleague (#102; spec #100, story 4). The same dialog saved again, whose answer was lost, makes one login. */
export function NewStaffDialog({ me, onClose, onMade }: NewStaffDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const staffId = useRef(uuidv7())
  const { control, handleSubmit, setError } = useForm<z.input<typeof NewStaffMember>, unknown, NewStaffMember>({
    resolver: zodResolver(NewStaffMember),
    mode: 'onTouched',
    defaultValues: { displayName: '', handle: '', roles: [] },
  })
  const add = useMutation({
    mutationFn: async (body: NewStaffMember) => {
      const { data, error, response } = await api.PUT('/api/p/{practiceId}/staff/{staffId}', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, staffId: staffId.current } },
        body,
      })
      if (data) return { password: data.password }
      if (titleOf(error) === 'Username taken') return null
      if (response.status !== 409) throw new Error(`a new staff member answered ${response.status}`)
      // An earlier try was saved as it was then; saving again makes somebody else.
      staffId.current = uuidv7()
      return 'already-added' as const
    },
    onSuccess: (answer, { displayName, handle }) => {
      if (answer === null) return setError('handle', { type: 'taken' }, { shouldFocus: true })
      if (answer === 'already-added') return
      onClose()
      onMade({ displayName, handle, password: answer.password })
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: settingsKey(me) }),
  })
  return (
    <Dialog
      open
      size="sm"
      title={t('staff.add')}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={add.isPending}>
            {t('action.add')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate style={stacked} onSubmit={handleSubmit((body) => add.mutate(body))}>
        {add.data === 'already-added' ? (
          <Banner status="danger" title={t('error.staffTaken.title')}>
            {t('error.staffTaken.body')}
          </Banner>
        ) : null}
        {add.isError ? (
          <Banner status="danger" title={t('error.save.title')}>
            {t('error.save.body')}
          </Banner>
        ) : null}
        <StaffNameField control={control} name="displayName" />
        <Controller
          control={control}
          name="handle"
          render={({ field, fieldState }) => (
            <TextField
              label={t('staff.username')}
              hint={t('staff.usernameHint')}
              required
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              {...field}
              error={
                fieldState.error && t(fieldState.error.type === 'taken' ? 'field.usernameTaken' : 'field.username')
              }
            />
          )}
        />
        <StaffRolesField control={control} name="roles" />
      </form>
    </Dialog>
  )
}
