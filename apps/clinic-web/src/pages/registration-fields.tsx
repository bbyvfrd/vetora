import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { type Me, NewClient, PatientDetails, SEXES, type SpeciesList } from '@vetora/contracts'
import { type Language, languageNames, languages } from '@vetora/i18n'
import { Button, Checkbox, Combobox, compareText, FormSection, RadioGroup, Select, TextField } from '@vetora/ui'
import { useState } from 'react'
import {
  type Control,
  Controller,
  type FieldError,
  type FieldPath,
  type UseFormSetValue,
  useWatch,
} from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { uuidv7 } from '../ids'
import { nameIn } from '../names'
import { practiceToday } from '../time'
import { DateField } from './date-field'

/**
 * What is typed of a client and of a patient (#21, #85), the same fields wherever they are registered or corrected. A
 * form has the group it is for, or both; React Hook Form validates them with the contracts' schemas.
 */

export type Species = SpeciesList['species'][number]

export const speciesQuery = (me: Me) =>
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

/** Both groups; the ids are the page's, and so is the phone of a registration, which starts with it. */
export const RegistrationFields = z.object({
  client: NewClient.pick({ firstName: true, lastName: true, preferredLanguage: true })
    .extend({
      patronymic: z.preprocess(blankToNull, NewClient.shape.patronymic),
      phone: NewClient.shape.phone.optional(),
    })
    .optional(),
  patient: PatientDetails.pick({
    name: true,
    speciesId: true,
    sex: true,
    birthDateIsEstimate: true,
    isNeutered: true,
  })
    .extend({
      breedId: z.preprocess(blankToNull, PatientDetails.shape.breedId),
      // Not after today is the picker's to hold, and the API's: both know the practice's day.
      birthDate: z.preprocess(blankToNull, PatientDetails.shape.birthDate),
      colour: z.preprocess(blankToNull, PatientDetails.shape.colour),
      microchipNumber: z.preprocess(blankToNull, PatientDetails.shape.microchipNumber),
      passportNumber: z.preprocess(blankToNull, PatientDetails.shape.passportNumber).optional(),
      notes: z.preprocess(blankToNull, PatientDetails.shape.notes).optional(),
    })
    .optional(),
})
export type RegistrationInput = z.input<typeof RegistrationFields>
export type RegistrationValues = z.output<typeof RegistrationFields>

/** A field's error in words, from the design system's messages: one line that says what to enter. */
export function useFieldError() {
  const { t } = useTranslation()
  return (name: FieldPath<RegistrationInput>, error: Pick<FieldError, 'type' | 'message'> | undefined) => {
    if (!error) return undefined
    switch (name) {
      case 'patient.name':
        return t('field.patient.name')
      case 'client.phone':
        return t('field.phone')
      case 'patient.birthDate':
        return t('field.date', { example: t('field.dateExample') })
      case 'patient.microchipNumber':
        return error.type === 'taken' ? t('field.microchipTaken') : t('field.microchip')
      default:
        return t('field.required')
    }
  }
}
export type FieldErrorOf = ReturnType<typeof useFieldError>

type TextName =
  | 'client.firstName'
  | 'client.lastName'
  | 'client.patronymic'
  | 'client.phone'
  | 'patient.name'
  | 'patient.colour'
  | 'patient.microchipNumber'
  | 'patient.passportNumber'

/** A text field bound to the form. */
export function TextInput(props: {
  control: Control<RegistrationInput>
  name: TextName
  label: string
  required?: boolean
  errorOf: FieldErrorOf
  inputMode?: 'numeric' | 'tel'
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
  /** The day the patient died, which they were born before. */
  diedOn?: string | null
}

/** The patient fields: name, species, breed (added inline when missing), sex, birth date, neutered, colour, microchip. */
export function PatientFields({ me, species, control, setValue, errorOf, language, diedOn }: PatientFieldsProps) {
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
            max={diedOn ?? practiceToday(me.practice.timeZone)}
            rangeMessage={diedOn ? t('field.birthBeforeDeath') : t('field.birthDate')}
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

type ClientFieldsProps = {
  control: Control<RegistrationInput>
  errorOf: FieldErrorOf
  /** Whether the phone is among them; a registration has asked for it already. */
  withPhone?: boolean
}

/** The client fields: first and last name, patronymic, the phone, and the language they are written to in. */
export function ClientFields({ control, errorOf, withPhone = false }: ClientFieldsProps) {
  const { t } = useTranslation()
  return (
    <FormSection title={t('client.title')}>
      <TextInput control={control} name="client.firstName" label={t('client.firstName')} required errorOf={errorOf} />
      <TextInput control={control} name="client.lastName" label={t('client.lastName')} required errorOf={errorOf} />
      <TextInput control={control} name="client.patronymic" label={t('client.patronymic')} errorOf={errorOf} />
      {withPhone ? (
        <TextInput
          control={control}
          name="client.phone"
          label={t('client.phone')}
          required
          inputMode="tel"
          errorOf={errorOf}
        />
      ) : null}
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
  )
}
