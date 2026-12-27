import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import type { ClientDetails, ClientRecord, Me } from '@vetora/contracts'
import { Button, Dialog, toast } from '@vetora/ui'
import { useId, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { against, refreshPatients } from '../api/patients'
import { ChangeProblem, useChanges } from './changes'
import {
  ClientFields,
  RegistrationFields,
  type RegistrationInput,
  type RegistrationValues,
  useFieldError,
} from './registration-fields'
import { stacked } from './stacked'

type EditClientDialogProps = { me: Me; client: ClientRecord; onClose: () => void }

/** A client's name, phone and language, corrected (#85; spec #83, story 9) against the version that was read. */
export function EditClientDialog({ me, client, onClose }: EditClientDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const errorOf = useFieldError()
  const [version] = useState(client.version)
  const { control, handleSubmit, formState } = useForm<RegistrationInput, unknown, RegistrationValues>({
    resolver: zodResolver(RegistrationFields),
    mode: 'onTouched',
    defaultValues: {
      client: {
        firstName: client.firstName ?? '',
        lastName: client.lastName ?? '',
        patronymic: client.patronymic ?? '',
        phone: client.phone ?? '',
        preferredLanguage: client.preferredLanguage,
      },
    },
  })
  const changes = useChanges<ClientRecord>(() => void refreshPatients(queryClient, me))
  const save = async (values: RegistrationValues) => {
    const saved = await changes.send(() =>
      api.PUT('/api/p/{practiceId}/clients/{clientId}/details', {
        params: { path: { practiceId: me.practice.id, clientId: client.id }, header: against(me, version) },
        // The form holds a client's fields, the phone among them.
        body: values.client as ClientDetails,
      }),
    )
    if (!saved) return
    toast({ title: t('toast.client.saved'), status: 'success' })
    onClose()
  }
  return (
    <Dialog
      open
      title={t('client.edit')}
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
      <form id={formId} noValidate style={stacked} onSubmit={handleSubmit(save)}>
        <ChangeProblem
          problem={changes.problem}
          onReload={() => {
            void refreshPatients(queryClient, me)
            onClose()
          }}
        />
        <ClientFields control={control} errorOf={errorOf} withPhone />
      </form>
    </Dialog>
  )
}
