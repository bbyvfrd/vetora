import { zodResolver } from '@hookform/resolvers/zod'
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  type Me,
  NewClient,
  NewPatient,
  PhoneLookup,
  type PhoneLookupResult,
  type Registration,
  SEXES,
  type SpeciesList,
} from '@vetora/contracts'
import { type Language, languageNames, languages } from '@vetora/i18n'
import {
  Banner,
  Button,
  Card,
  Checkbox,
  Combobox,
  compareText,
  FormSection,
  RadioGroup,
  Select,
  TextField,
  toast,
} from '@vetora/ui'
import { useState } from 'react'
import {
  type Control,
  Controller,
  type FieldError,
  type FieldPath,
  type UseFormSetValue,
  useForm,
  useWatch,
} from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { refusalsOf } from '../api/refusals'
import { uuidv7 } from '../ids'
import { fullName, nameIn } from '../names'
import { DateField } from './date-field'
import { LoadProblem } from './load-problem'
import { stacked } from './stacked'

/**
 * Whom an appointment or an arrival is for (#21, #80; spec #18, "Web app"; stories 23 to 26): it starts with the phone,
 * then shows the clients on a known number with their patients, each with Select, and New patient; or the client and
 * patient fields for an unknown one. A new client on a number another client has is warned about and never blocked. Save
 * sends one registration with ids made when the form opened, so a retry changes nothing, and selects the new patient.
 * React Hook Form validates with the contracts' schemas.
 */

/** A registered client with the patient of theirs that was chosen. */
export type Picked = { client: { id: string; name: string }; patient: { id: string; name: string } }

type Species = SpeciesList['species'][number]

const speciesQuery = (me: Me) =>
  queryOptions({
    queryKey: ['species', me.practice.id] as const,
    queryFn: async (): Promise<SpeciesList> => {
      const { data, response } = await api.GET('/api/p/{practiceId}/species', { params: practiceParams(me) })
      if (!data) throw new Error(`species answered ${response.status}`)
      return data
    },
  })

/** Blank text is no value: the optional fields send null, as the API stores them. */
const blankToNull = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? null : value)

/** Today in the browser, `YYYY-MM-DD`: the latest birth date the picker offers; the API holds the practice's today. */
function todayIso(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

/** The client and patient fields, validated with the contracts' schemas; the ids and the phone are the page's. */
const RegistrationFields = z.object({
  client: NewClient.pick({ firstName: true, lastName: true, preferredLanguage: true })
    .extend({ patronymic: z.preprocess(blankToNull, NewClient.shape.patronymic) })
    .optional(),
  patient: NewPatient.pick({
    name: true,
    speciesId: true,
    sex: true,
    birthDateIsEstimate: true,
    isNeutered: true,
  }).extend({
    breedId: z.preprocess(blankToNull, NewPatient.shape.breedId),
    birthDate: z.preprocess(
      blankToNull,
      NewPatient.shape.birthDate.refine((date) => !date || date <= todayIso(), { message: 'future' }),
    ),
    colour: z.preprocess(blankToNull, NewPatient.shape.colour),
    microchipNumber: z.preprocess(blankToNull, NewPatient.shape.microchipNumber),
  }),
})
type RegistrationInput = z.input<typeof RegistrationFields>
type RegistrationValues = z.output<typeof RegistrationFields>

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

/** The phone it starts with, looked up by a POST, so the number never reaches a URL (spec 0001). */
function PhoneSearch({ me, onFound }: { me: Me; onFound: (phone: string, result: PhoneLookupResult) => void }) {
  const { t } = useTranslation()
  const { control, handleSubmit } = useForm({ resolver: zodResolver(PhoneLookup), defaultValues: { phone: '' } })
  const lookup = useMutation({
    mutationFn: async ({ phone }: PhoneLookup) => {
      const { data, response } = await api.POST('/api/p/{practiceId}/clients/lookup', {
        params: practiceParams(me),
        body: { phone },
      })
      if (!data) throw new Error(`lookup answered ${response.status}`)
      return data
    },
    // The number as typed, which a new client's contact keeps beside its normalised form.
    onSuccess: (result, { phone }) => onFound(phone, result),
  })
  return (
    <form noValidate onSubmit={handleSubmit((values) => lookup.mutate(values))}>
      {lookup.isError ? (
        <Banner status="danger" title={t('error.load.title')}>
          {t('error.load.body')}
        </Banner>
      ) : null}
      <FormSection title={t('client.phone')} columns={1}>
        <Controller
          control={control}
          name="phone"
          render={({ field, fieldState }) => (
            <TextField
              label={t('client.phone')}
              type="tel"
              inputMode="tel"
              autoComplete="off"
              required
              name={field.name}
              value={field.value}
              onChange={field.onChange}
              onBlur={field.onBlur}
              error={
                fieldState.error ? (field.value.trim() === '' ? t('field.required') : t('field.phone')) : undefined
              }
            />
          )}
        />
        <div>
          <Button type="submit" icon="search" loading={lookup.isPending}>
            {t('newVisit.search')}
          </Button>
        </div>
      </FormSection>
    </form>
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

/** A field's error in words, from the design system's messages: one line that says what to enter. */
function useFieldError() {
  const { t } = useTranslation()
  return (name: FieldPath<RegistrationInput>, error: Pick<FieldError, 'type' | 'message'> | undefined) => {
    if (!error) return undefined
    switch (name) {
      case 'patient.name':
        return t('field.patient.name')
      case 'patient.birthDate':
        return error.message === 'future' ? t('field.birthDate') : t('field.date', { example: t('field.dateExample') })
      case 'patient.microchipNumber':
        return error.type === 'taken' ? t('field.microchipTaken') : t('field.microchip')
      default:
        return t('field.required')
    }
  }
}
type FieldErrorOf = ReturnType<typeof useFieldError>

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
      // The client fields are on the form exactly when the client is new, so the schema has them then.
      const fields = values.client as NonNullable<RegistrationValues['client']>
      const body: Registration = {
        client: owner ? { type: 'existing', id: owner.id } : { type: 'new', id: ids.client, ...fields, phone },
        patient: { type: 'new', id: ids.patient, ...values.patient },
      }
      const { error, response } = await api.PUT('/api/p/{practiceId}/registrations', {
        params: practiceParams(me),
        body,
      })
      if (response.ok) {
        return {
          client: owner ?? { id: ids.client, name: fullName({ ...fields, patronymic: fields.patronymic ?? null }) },
          patient: { id: ids.patient, name: values.patient.name },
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
      {owner ? null : (
        <FormSection title={t('client.title')}>
          <TextInput
            control={control}
            name="client.firstName"
            label={t('client.firstName')}
            required
            errorOf={errorOf}
          />
          <TextInput control={control} name="client.lastName" label={t('client.lastName')} required errorOf={errorOf} />
          <TextInput control={control} name="client.patronymic" label={t('client.patronymic')} errorOf={errorOf} />
          <Controller
            control={control}
            name="client.preferredLanguage"
            render={({ field }) => (
              <Select
                label={t('client.preferredLanguage')}
                name={field.name}
                value={field.value}
                onChange={(event) => field.onChange(event.target.value)}
                options={languages.map((language) => ({ value: language, label: languageNames[language] }))}
              />
            )}
          />
        </FormSection>
      )}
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

type TextName =
  | 'client.firstName'
  | 'client.lastName'
  | 'client.patronymic'
  | 'patient.name'
  | 'patient.colour'
  | 'patient.microchipNumber'

/** A text field bound to the form. */
function TextInput(props: {
  control: Control<RegistrationInput>
  name: TextName
  label: string
  required?: boolean
  errorOf: FieldErrorOf
  inputMode?: 'numeric'
}) {
  const { control, name, label, required, errorOf, inputMode } = props
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <TextField
          label={label}
          required={required}
          inputMode={inputMode}
          name={field.name}
          value={typeof field.value === 'string' ? field.value : ''}
          onChange={field.onChange}
          onBlur={field.onBlur}
          error={errorOf(name, fieldState.error)}
        />
      )}
    />
  )
}

type PatientFieldsProps = {
  me: Me
  species: Species[]
  control: Control<RegistrationInput>
  setValue: UseFormSetValue<RegistrationInput>
  errorOf: FieldErrorOf
  language: string
}

/** The patient fields: name, species, breed (added inline when missing), sex, birth date, neutered, colour, microchip. */
function PatientFields({ me, species, control, setValue, errorOf, language }: PatientFieldsProps) {
  const { t } = useTranslation()
  return (
    <FormSection title={t('patient.title')}>
      <TextInput control={control} name="patient.name" label={t('patient.name')} required errorOf={errorOf} />
      <Controller
        control={control}
        name="patient.speciesId"
        render={({ field, fieldState }) => (
          <Select
            label={t('patient.species')}
            required
            name={field.name}
            value={field.value ?? ''}
            onChange={(event) => {
              field.onChange(event.target.value)
              // A breed belongs to one species.
              setValue('patient.breedId', null)
            }}
            onBlur={field.onBlur}
            placeholder={t('action.select')}
            options={species.map((item) => ({ value: item.id, label: nameIn(item.name, language) }))}
            error={errorOf('patient.speciesId', fieldState.error)}
          />
        )}
      />
      <BreedField me={me} species={species} control={control} language={language} />
      <Controller
        control={control}
        name="patient.sex"
        render={({ field, fieldState }) => (
          <RadioGroup
            label={t('patient.sex')}
            required
            orientation="horizontal"
            name={field.name}
            value={field.value ?? ''}
            onChange={field.onChange}
            options={SEXES.map((sex) => ({ value: sex, label: t(`sex.${sex}`) }))}
            error={errorOf('patient.sex', fieldState.error)}
          />
        )}
      />
      <Controller
        control={control}
        name="patient.birthDate"
        render={({ field, fieldState }) => (
          <DateField
            label={t('patient.birthDate')}
            field={field}
            max={todayIso()}
            rangeMessage={errorOf('patient.birthDate', { type: 'custom', message: 'future' })}
            error={errorOf('patient.birthDate', fieldState.error)}
          />
        )}
      />
      <Controller
        control={control}
        name="patient.birthDateIsEstimate"
        render={({ field }) => (
          <Checkbox
            label={t('patient.birthDateEstimated')}
            name={field.name}
            checked={Boolean(field.value)}
            onChange={(event) => field.onChange(event.target.checked)}
          />
        )}
      />
      <Controller
        control={control}
        name="patient.isNeutered"
        render={({ field }) => (
          <RadioGroup
            label={t('patient.neutered')}
            orientation="horizontal"
            name={field.name}
            value={field.value === undefined ? '' : field.value ? 'yes' : 'no'}
            onChange={(value) => field.onChange(value === 'yes')}
            options={[
              { value: 'yes', label: t('answer.yes') },
              { value: 'no', label: t('answer.no') },
            ]}
          />
        )}
      />
      <TextInput control={control} name="patient.colour" label={t('patient.colour')} errorOf={errorOf} />
      <TextInput
        control={control}
        name="patient.microchipNumber"
        label={t('patient.microchipNumber')}
        inputMode="numeric"
        errorOf={errorOf}
      />
    </FormSection>
  )
}

/**
 * The breed: one of the species' breeds, or one added inline with its name in the screen's language (spec #18), which
 * the species list then carries and the field takes at once.
 */
function BreedField({
  me,
  species,
  control,
  language,
}: {
  me: Me
  species: Species[]
  control: Control<RegistrationInput>
  language: string
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const speciesId = useWatch({ control, name: 'patient.speciesId' })
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const add = useMutation({
    mutationFn: async (input: { speciesId: string; name: string }) => {
      const breedId = uuidv7()
      const { data, response } = await api.PUT('/api/p/{practiceId}/breeds/{breedId}', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, breedId } },
        body: { speciesId: input.speciesId, language: language as Language, name: input.name },
      })
      if (!data) throw new Error(`breed answered ${response.status}`)
      return data
    },
    onSuccess: (breed) => {
      queryClient.setQueryData(speciesQuery(me).queryKey, (current) =>
        current
          ? {
              species: current.species.map((item) =>
                item.id === breed.speciesId && !item.breeds.some((known) => known.id === breed.id)
                  ? { ...item, breeds: [...item.breeds, { id: breed.id, name: breed.name }] }
                  : item,
              ),
            }
          : current,
      )
      setAdding(false)
      setName('')
    },
  })
  const breeds = species.find((item) => item.id === speciesId)?.breeds ?? []

  return (
    <Controller
      control={control}
      name="patient.breedId"
      render={({ field }) => {
        if (adding) {
          const submit = () => {
            if (!speciesId || name.trim() === '') return
            add.mutate({ speciesId, name: name.trim() }, { onSuccess: (breed) => field.onChange(breed.id) })
          }
          return (
            <div>
              <TextField
                label={t('patient.breed')}
                value={name}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  submit()
                }}
                error={add.isError ? t('error.save.title') : undefined}
              />
              <Button size="sm" loading={add.isPending} onClick={submit}>
                {t('action.add')}
              </Button>
            </div>
          )
        }
        return (
          <div>
            <Combobox
              label={t('patient.breed')}
              options={breeds
                .map((breed) => ({ value: breed.id, label: nameIn(breed.name, language) }))
                .sort((a, b) => compareText(a.label, b.label, language))}
              value={typeof field.value === 'string' ? field.value : null}
              onChange={(value) => field.onChange(value)}
              emptyText={t('empty.search.title')}
              clearLabel={t('action.clear')}
              disabled={!speciesId}
            />
            <Button variant="ghost" size="sm" icon="add" disabled={!speciesId} onClick={() => setAdding(true)}>
              {t('patient.addBreed')}
            </Button>
          </div>
        )
      }}
    />
  )
}
