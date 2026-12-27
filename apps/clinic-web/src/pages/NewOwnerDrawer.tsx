import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import type { Me, NewOwner, PatientRecord, PatientVersion, PhoneLookupResult } from '@vetora/contracts'
import { Banner, Button, Drawer, RadioGroup, toast } from '@vetora/ui'
import { useId, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { patientParams, refreshPatients } from '../api/patients'
import { uuidv7 } from '../ids'
import { fullName } from '../names'
import { ChangeProblem, useChanges } from './changes'
import { PhoneSearch } from './PhoneSearch'
import {
  ClientFields,
  RegistrationFields,
  type RegistrationInput,
  type RegistrationValues,
  useFieldError,
} from './registration-fields'
import { stacked } from './stacked'

type NewOwnerDrawerProps = { me: Me; patient: PatientRecord; onClose: () => void }

/** Somebody the phone has not found: they are registered as they become the owner. */
const NEW = 'new'

/**
 * Who owns the patient from today (PT-1; #85; spec #83, story 7): found by phone, or registered on it. The earlier
 * owner's period ends today, and what they were invoiced for stays theirs.
 */
export function NewOwnerDrawer({ me, patient, onClose }: NewOwnerDrawerProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const errorOf = useFieldError()
  const [found, setFound] = useState<{ phone: string; clients: PhoneLookupResult['clients'] }>()
  const [chosen, setChosen] = useState('')
  const [unchosen, setUnchosen] = useState(false)
  // The owner the person sees as they start, and ids made once: a second try changes nothing.
  const [ids] = useState(() => ({ ownership: uuidv7(), client: uuidv7(), insteadOf: patient.owner?.id ?? null }))
  const { control, handleSubmit } = useForm<RegistrationInput, unknown, RegistrationValues>({
    resolver: zodResolver(RegistrationFields),
    mode: 'onTouched',
    defaultValues: { client: { firstName: '', lastName: '', patronymic: '', preferredLanguage: me.language } },
  })
  const changes = useChanges<PatientVersion>(() => void refreshPatients(queryClient, me), [409, 412])
  const give = async (client: NewOwner['client']) => {
    const done = await changes.send(() =>
      api.PUT('/api/p/{practiceId}/patients/{patientId}/owners/{ownershipId}', {
        params: {
          ...patientParams(me, patient.id),
          path: { ...patientParams(me, patient.id).path, ownershipId: ids.ownership },
        },
        body: { client, insteadOf: ids.insteadOf },
      }),
    )
    if (!done) return
    toast({ title: t('toast.patient.owner'), status: 'success' })
    onClose()
  }
  const register = handleSubmit((values) =>
    // The form holds a client's fields and no patient's.
    give({
      type: 'new',
      id: ids.client,
      ...(values.client as NonNullable<RegistrationValues['client']>),
      phone: found?.phone ?? '',
    }),
  )

  return (
    <Drawer
      open
      title={t('patient.newOwner')}
      subtitle={patient.name}
      onClose={onClose}
      closeLabel={t('action.close')}
      dismissible={found === undefined}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} disabled={!found} loading={changes.sending}>
            {t('action.save')}
          </Button>
        </>
      }
    >
      <div style={stacked}>
        <ChangeProblem
          problem={changes.problem}
          onReload={() => {
            void refreshPatients(queryClient, me)
            onClose()
          }}
        />
        <PhoneSearch
          me={me}
          onFound={(phone, { clients }) => {
            setFound({ phone, clients })
            setChosen(clients.length === 0 ? NEW : '')
            setUnchosen(false)
          }}
        />
        {found ? (
          <form
            id={formId}
            noValidate
            style={stacked}
            onSubmit={(event) => {
              if (chosen === NEW) return void register(event)
              event.preventDefault()
              if (chosen === '') return setUnchosen(true)
              void give({ type: 'existing', id: chosen })
            }}
          >
            {found.clients.length > 0 ? (
              <RadioGroup
                label={t('patient.newOwnerWho')}
                required
                value={chosen}
                onChange={(value) => {
                  setChosen(value)
                  setUnchosen(false)
                }}
                options={[
                  ...found.clients.map((client) => ({
                    value: client.id,
                    label: fullName(client),
                    hint:
                      client.id === ids.insteadOf
                        ? t('patient.ownerNow')
                        : client.patients.map(({ name }) => name).join(', '),
                    disabled: client.id === ids.insteadOf,
                  })),
                  { value: NEW, label: t('newVisit.newClient') },
                ]}
                error={unchosen ? t('field.owner') : undefined}
              />
            ) : null}
            {chosen === NEW ? (
              <>
                {found.clients.length > 0 ? (
                  <Banner status="warning" title={t('warning.phoneShared.title')}>
                    {t('warning.phoneShared.body')}
                  </Banner>
                ) : null}
                <ClientFields control={control} errorOf={errorOf} />
              </>
            ) : null}
          </form>
        ) : null}
      </div>
    </Drawer>
  )
}
