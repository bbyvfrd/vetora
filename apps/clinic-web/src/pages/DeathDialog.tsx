import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import { CalendarDay, type Me, type PatientRecord, type PatientVersion } from '@vetora/contracts'
import { Button, Dialog, toast } from '@vetora/ui'
import { useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { against, patientParams, refreshPatients } from '../api/patients'
import { practiceToday } from '../time'
import { ChangeProblem, useChanges } from './changes'
import { DateField } from './date-field'
import { stacked } from './stacked'

/** Record the day a patient died, or, with null, that they are alive after all, against a version (PT-4). */
export const changeLife = (me: Me, { id, version }: PatientVersion, deceasedOn: string | null) =>
  api.PUT('/api/p/{practiceId}/patients/{patientId}/life', {
    params: { path: patientParams(me, id).path, header: against(me, version) },
    body: { deceasedOn },
  })

const DeathFields = z.object({ deceasedOn: CalendarDay })

type DeathDialogProps = { me: Me; patient: PatientRecord; onClose: () => void }

/** The day the patient died (PT-4; #85; spec #83, story 8). The record keeps everything, and this can be taken back. */
export function DeathDialog({ me, patient, onClose }: DeathDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const today = practiceToday(me.practice.timeZone)
  const [version] = useState(patient.version)
  const { control, handleSubmit, formState } = useForm({
    resolver: zodResolver(DeathFields),
    defaultValues: { deceasedOn: today },
  })
  const changes = useChanges<PatientVersion>(() => void refreshPatients(queryClient, me))
  const save = async ({ deceasedOn }: z.output<typeof DeathFields>) => {
    if (!(await changes.send(() => changeLife(me, { id: patient.id, version }, deceasedOn)))) return
    toast({ title: t('toast.patient.deceased'), status: 'success' })
    onClose()
  }
  return (
    <Dialog
      open
      size="sm"
      title={t('confirm.death.title', { patient: patient.name })}
      onClose={onClose}
      closeLabel={t('action.close')}
      dismissible={!formState.isDirty}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={changes.sending}>
            {t('patient.recordDeath')}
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
        <p>{t('confirm.death.body')}</p>
        <Controller
          control={control}
          name="deceasedOn"
          render={({ field, fieldState }) => (
            <DateField
              label={t('patient.deceasedOn')}
              required
              field={field}
              min={patient.birthDate ?? undefined}
              max={today}
              rangeMessage={t(patient.birthDate ? 'field.deathBetween' : 'field.deathDate')}
              error={fieldState.error && t('field.required')}
            />
          )}
        />
      </form>
    </Dialog>
  )
}
