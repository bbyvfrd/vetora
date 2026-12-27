import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import { type Branch, BranchInput, type ClinicSettings, type Me } from '@vetora/contracts'
import { Button, Dialog, TextField, toast } from '@vetora/ui'
import { useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { against } from '../api/patients'
import { practiceParams } from '../api/practice'
import { refusalsOf } from '../api/refusals'
import { clinicQuery } from '../api/settings'
import { uuidv7 } from '../ids'
import { meQuery } from '../session'
import { blankToNull } from './blank-to-null'
import { ChangeProblem, useChanges } from './changes'
import { OptionalPhoneField } from './optional-phone-field'
import { stacked } from './stacked'

const Fields = z.object({
  name: BranchInput.shape.name,
  address: z.preprocess(blankToNull, BranchInput.shape.address),
  phone: z.preprocess(blankToNull, BranchInput.shape.phone),
})
type Typed = { name: string; address: string; phone: string }

type BranchDialogProps = {
  me: Me
  /** The branch to change; null for a new one. */
  branch: Branch | null
  onClose: () => void
}

/** A branch: what it is called and where it is (#104). A new one starts with a store and a room of its own. */
export function BranchDialog({ me, branch, onClose }: BranchDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const [id, setId] = useState(() => branch?.id ?? uuidv7())
  const query = clinicQuery(me)
  const changes = useChanges<ClinicSettings>(
    (answer) => {
      queryClient.setQueryData(query.queryKey, answer)
      // Whoever is signed in may work at the new branch, or sees the old one by its new name.
      void queryClient.invalidateQueries({ queryKey: meQuery.queryKey })
    },
    [404, 409, 412],
  )
  const { control, formState, handleSubmit, setError } = useForm<Typed, unknown, BranchInput>({
    resolver: zodResolver(Fields as z.ZodType<BranchInput, Typed>),
    mode: 'onTouched',
    defaultValues: { name: branch?.name ?? '', address: branch?.address ?? '', phone: branch?.phone ?? '' },
  })
  const path = { practiceId: me.practice.id, locationId: id }
  const send = (body: BranchInput) =>
    branch
      ? api.PUT('/api/p/{practiceId}/locations/{locationId}/details', {
          params: { path, header: against(me, branch.version) },
          body,
        })
      : api.PUT('/api/p/{practiceId}/locations/{locationId}', { params: { ...practiceParams(me), path }, body })
  const save = handleSubmit(async (body) => {
    let taken = false
    const saved = await changes.send(async () => {
      const answer = await send(body)
      taken = refusalsOf(answer.error).some(({ code }) => code === 'name_taken')
      return answer
    })
    if (taken) {
      changes.clearProblem()
      return setError('name', { type: 'taken' }, { shouldFocus: true })
    }
    if (!saved) return
    toast({ title: t('toast.clinic.branch'), status: 'success' })
    onClose()
  })
  return (
    <Dialog
      open
      size="sm"
      title={branch?.name ?? t('branch.add')}
      onClose={onClose}
      closeLabel={t('action.close')}
      dismissible={!formState.isDirty}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={changes.sending}>
            {t('action.save')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate style={stacked} onSubmit={save}>
        <ChangeProblem
          problem={changes.problem}
          onReload={() => {
            void queryClient.invalidateQueries({ queryKey: query.queryKey })
            changes.clearProblem()
            // A new one keeps what is typed, under another id; a changed one is opened again as it now stands.
            if (branch) onClose()
            else setId(uuidv7())
          }}
        />
        {branch ? null : <p>{t('branch.addNote')}</p>}
        <Controller
          control={control}
          name="name"
          render={({ field, fieldState }) => (
            <TextField
              label={t('branch.name')}
              required
              autoComplete="off"
              {...field}
              error={
                fieldState.error && t(fieldState.error.type === 'taken' ? 'field.branchNameTaken' : 'field.branchName')
              }
            />
          )}
        />
        <Controller
          control={control}
          name="address"
          render={({ field, fieldState }) => (
            <TextField
              label={t('clinic.address')}
              autoComplete="off"
              {...field}
              error={fieldState.error && t('field.address')}
            />
          )}
        />
        <OptionalPhoneField control={control} name="phone" />
      </form>
    </Dialog>
  )
}
