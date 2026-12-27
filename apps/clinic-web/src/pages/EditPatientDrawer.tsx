import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { type Me, PATIENT_NOTES_MAX, type PatientRecord, type PatientVersion } from '@vetora/contracts'
import { Banner, Button, Drawer, FormSection, Skeleton, TextArea, toast } from '@vetora/ui'
import { useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { against, patientParams, refreshPatients } from '../api/patients'
import { refusalsOf } from '../api/refusals'
import { ChangeProblem, useChanges } from './changes'
import { LoadProblem } from './load-problem'
import {
  PatientFields,
  RegistrationFields,
  type RegistrationInput,
  type RegistrationValues,
  speciesQuery,
  TextInput,
  useFieldError,
} from './registration-fields'
import { stacked } from './stacked'

type EditPatientDrawerProps = { me: Me; patient: PatientRecord; onClose: () => void }

/**
 * The patient's details, corrected (#85; spec #83, story 6): the fields they were registered with, then the passport and
 * the notes. They are saved against the version the form opened with, so a colleague's change is never written over.
 */
export function EditPatientDrawer({ me, patient, onClose }: EditPatientDrawerProps) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const errorOf = useFieldError()
  const catalog = useQuery(speciesQuery(me))
  const [version] = useState(patient.version)
  const { control, handleSubmit, setValue, setError, formState } = useForm<
    RegistrationInput,
    unknown,
    RegistrationValues
  >({
    resolver: zodResolver(RegistrationFields),
    mode: 'onTouched',
    defaultValues: {
      patient: {
        name: patient.name,
        speciesId: patient.speciesId,
        breedId: patient.breedId,
        sex: patient.sex,
        birthDate: patient.birthDate ?? '',
        birthDateIsEstimate: patient.birthDateIsEstimate,
        isNeutered: patient.isNeutered,
        colour: patient.colour ?? '',
        microchipNumber: patient.microchipNumber ?? '',
        passportNumber: patient.passportNumber ?? '',
        notes: patient.notes ?? '',
      },
    },
  })
  const changes = useChanges<PatientVersion>(() => void refreshPatients(queryClient, me))
  const save = async (values: RegistrationValues) => {
    let taken = false
    const saved = await changes.send(async () => {
      const answer = await api.PUT('/api/p/{practiceId}/patients/{patientId}/details', {
        params: { path: patientParams(me, patient.id).path, header: against(me, version) },
        // The form holds these fields and no client's.
        body: values.patient as NonNullable<RegistrationValues['patient']>,
      })
      taken = refusalsOf(answer.error).some(({ code }) => code === 'taken')
      return answer
    })
    if (taken) {
      changes.clearProblem()
      setError('patient.microchipNumber', { type: 'taken' }, { shouldFocus: true })
    }
    if (!saved) return
    toast({ title: t('toast.patient.saved'), status: 'success' })
    onClose()
  }
  return (
    <Drawer
      open
      size="lg"
      title={t('patient.edit')}
      onClose={onClose}
      closeLabel={t('action.close')}
      dismissible={!formState.isDirty}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={changes.sending} disabled={!catalog.data}>
            {t('action.save')}
          </Button>
        </>
      }
    >
      {catalog.isError ? <LoadProblem onRetry={() => void catalog.refetch()} /> : null}
      {catalog.isPending ? <Skeleton variant="block" lines={6} /> : null}
      {catalog.data ? (
        <form id={formId} noValidate style={stacked} onSubmit={handleSubmit(save)}>
          {formState.submitCount > 0 && Object.keys(formState.errors).length > 0 ? (
            <Banner status="danger" title={t('form.check')} />
          ) : null}
          <ChangeProblem
            problem={changes.problem}
            onReload={() => {
              void refreshPatients(queryClient, me)
              onClose()
            }}
          />
          <PatientFields
            me={me}
            species={catalog.data.species}
            control={control}
            setValue={setValue}
            errorOf={errorOf}
            language={i18n.language}
            diedOn={patient.deceasedOn}
          />
          <FormSection title={t('patient.notes')}>
            <TextInput
              control={control}
              name="patient.passportNumber"
              label={t('patient.passportNumber')}
              errorOf={errorOf}
            />
            <Controller
              control={control}
              name="patient.notes"
              render={({ field }) => (
                <TextArea
                  className="vt-span-all"
                  label={t('patient.notes')}
                  hint={t('patient.notesHint')}
                  rows={3}
                  maxLength={PATIENT_NOTES_MAX}
                  {...field}
                  value={typeof field.value === 'string' ? field.value : ''}
                />
              )}
            />
          </FormSection>
        </form>
      ) : null}
    </Drawer>
  )
}
