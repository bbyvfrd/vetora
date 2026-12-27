import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery } from '@tanstack/react-query'
import type { Me, PhoneLookupResult, Registration } from '@vetora/contracts'
import { Banner, Button, Card, toast } from '@vetora/ui'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { refusalsOf } from '../api/refusals'
import { uuidv7 } from '../ids'
import { fullName, nameIn } from '../names'
import { LoadProblem } from './load-problem'
import { PhoneSearch } from './PhoneSearch'
import {
  ClientFields,
  PatientFields,
  RegistrationFields,
  type RegistrationInput,
  type RegistrationValues,
  type Species,
  speciesQuery,
  useFieldError,
} from './registration-fields'
import { stacked } from './stacked'

/**
 * Whom an appointment or an arrival is for (#21, #80; spec #18, "Web app"; stories 23 to 26): it starts with the phone,
 * then shows the clients on a known number with their patients, each with Select, and New patient; or the client and
 * patient fields for an unknown one. A new client on a number another client has is warned about and never blocked. Save
 * sends one registration with ids made when the form opened, so a retry changes nothing, and selects the new patient.
 */

/** A registered client with the patient of theirs that was chosen. */
export type Picked = { client: { id: string; name: string }; patient: { id: string; name: string } }

/** What shows under the phone: the clients a known number found, then a registration's fields. */
type Step =
  | { kind: 'phone' }
  | { kind: 'found' }
  | { kind: 'new-client' }
  | { kind: 'new-patient'; client: Picked['client'] }

type Found = { phone: string; result: PhoneLookupResult }

export function PatientPicker({ me, onPicked }: { me: Me; onPicked: (picked: Picked) => void }) {
  const { t } = useTranslation()
  // Asked for at once, so the species are there by the time the fields or a found client's patients show.
  const catalog = useQuery(speciesQuery(me))
  const [found, setFound] = useState<Found>()
  const [step, setStep] = useState<Step>({ kind: 'phone' })
  const owner = step.kind === 'new-patient' ? step.client : undefined
  return (
    <>
      {catalog.isError ? <LoadProblem onRetry={() => void catalog.refetch()} /> : null}
      <PhoneSearch
        me={me}
        onFound={(phone, result) => {
          setFound({ phone, result })
          setStep(result.clients.length > 0 ? { kind: 'found' } : { kind: 'new-client' })
        }}
      />
      {found && found.result.clients.length > 0 ? (
        <FoundClients
          species={catalog.data?.species ?? []}
          found={found.result}
          onPicked={onPicked}
          onNewPatient={(client) => setStep({ kind: 'new-patient', client })}
          onNewClient={() => setStep({ kind: 'new-client' })}
        />
      ) : null}
      {found && (step.kind === 'new-client' || owner) ? (
        <RegistrationForm
          // A new form, with new ids, for each number and each choice.
          key={`${found.phone}:${owner?.id ?? 'new'}`}
          me={me}
          species={catalog.data?.species ?? []}
          phone={found.phone}
          owner={owner}
          shared={!owner && found.result.clients.length > 0}
          onSaved={(picked) => {
            toast({ title: t('toast.patient.saved'), status: 'success' })
            onPicked(picked)
          }}
        />
      ) : null}
    </>
  )
}

/** The clients a known number found, each with the patients they own today, and the way to a new patient or client. */
function FoundClients({
  species,
  found,
  onPicked,
  onNewPatient,
  onNewClient,
}: {
  species: Species[]
  found: PhoneLookupResult
  onPicked: (picked: Picked) => void
  onNewPatient: (client: Picked['client']) => void
  onNewClient: () => void
}) {
  const { t, i18n } = useTranslation()
  const speciesName = (id: string) => {
    const item = species.find((entry) => entry.id === id)
    return item ? nameIn(item.name, i18n.language) : ''
  }
  return (
    <Card
      title={t('newVisit.clients')}
      footer={
        <Button variant="ghost" icon="person_add" onClick={onNewClient}>
          {t('newVisit.newClient')}
        </Button>
      }
    >
      {found.clients.map((found) => {
        const client = { id: found.id, name: fullName(found) }
        return (
          <section key={client.id} aria-label={client.name}>
            <h3>{client.name}</h3>
            <ul>
              {found.patients.map(({ id, name, speciesId }) => (
                <li key={id}>
                  <span>{name}</span> · <span>{speciesName(speciesId)}</span>{' '}
                  <Button
                    size="sm"
                    aria-label={`${t('action.select')}: ${name}`}
                    onClick={() => onPicked({ client, patient: { id, name } })}
                  >
                    {t('action.select')}
                  </Button>
                </li>
              ))}
            </ul>
            <Button variant="ghost" size="sm" icon="add" onClick={() => onNewPatient(client)}>
              {t('newVisit.newPatient')}
            </Button>
          </section>
        )
      })}
    </Card>
  )
}

type RegistrationFormProps = {
  me: Me
  species: Species[]
  /** The number as typed, which a new client's contact keeps. */
  phone: string
  /** Whose patient this is; left out for a new client. */
  owner?: Picked['client']
  /** Another client already has the number: the warning shows, and saving goes on. */
  shared: boolean
  onSaved: (picked: Picked) => void
}

/** The client fields of a new client (when there is one) and the patient fields, saved in one registration. */
function RegistrationForm({ me, species, phone, owner, shared, onSaved }: RegistrationFormProps) {
  const { t, i18n } = useTranslation()
  const errorOf = useFieldError()
  // Made once, when the form opens: every try sends the same ids (spec 0001, "API conventions": safe retries).
  const [ids] = useState(() => ({ client: uuidv7(), patient: uuidv7() }))
  const { control, handleSubmit, formState, setError, setValue } = useForm<
    RegistrationInput,
    unknown,
    RegistrationValues
  >({
    resolver: zodResolver(RegistrationFields),
    mode: 'onTouched',
    defaultValues: {
      client: owner ? undefined : { firstName: '', lastName: '', patronymic: '', preferredLanguage: me.language },
      patient: { name: '', breedId: null, birthDate: '', birthDateIsEstimate: false, colour: '', microchipNumber: '' },
    },
  })
  const save = useMutation({
    /** The patient saved, or nothing when the microchip is another's: the one refusal a person can mend here. */
    mutationFn: async (values: RegistrationValues): Promise<Picked | undefined> => {
      // The patient fields are always on this form, the client's exactly when the client is new.
      const fields = values.client as NonNullable<RegistrationValues['client']>
      const patient = values.patient as NonNullable<RegistrationValues['patient']>
      const body: Registration = {
        client: owner ? { type: 'existing', id: owner.id } : { type: 'new', id: ids.client, ...fields, phone },
        patient: { type: 'new', id: ids.patient, ...patient },
      }
      const { error, response } = await api.PUT('/api/p/{practiceId}/registrations', {
        params: practiceParams(me),
        body,
      })
      if (response.ok) {
        return {
          client: owner ?? { id: ids.client, name: fullName({ ...fields, patronymic: fields.patronymic ?? null }) },
          patient: { id: ids.patient, name: patient.name },
        }
      }
      if (
        refusalsOf(error).some(({ path, code }) => path.join('.') === 'patient.microchipNumber' && code === 'taken')
      ) {
        return undefined
      }
      throw new Error(`registration answered ${response.status}`)
    },
    onSuccess: (picked) => {
      if (picked) onSaved(picked)
      else setError('patient.microchipNumber', { type: 'taken' }, { shouldFocus: true })
    },
  })
  const invalid = formState.submitCount > 0 && Object.keys(formState.errors).length > 0

  return (
    <form noValidate style={stacked} onSubmit={handleSubmit((values) => save.mutate(values))}>
      {shared ? (
        <Banner status="warning" title={t('warning.phoneShared.title')}>
          {t('warning.phoneShared.body')}
        </Banner>
      ) : null}
      {invalid ? <Banner status="danger" title={t('form.check')} /> : null}
      {save.isError && !invalid ? (
        <Banner status="danger" title={t('error.save.title')}>
          {t('error.save.body')}
        </Banner>
      ) : null}
      {owner ? null : <ClientFields control={control} errorOf={errorOf} />}
      <PatientFields
        me={me}
        species={species}
        control={control}
        setValue={setValue}
        errorOf={errorOf}
        language={i18n.language}
      />
      <div>
        <Button variant="primary" type="submit" loading={save.isPending}>
          {t('newVisit.save')}
        </Button>
      </div>
    </form>
  )
}
