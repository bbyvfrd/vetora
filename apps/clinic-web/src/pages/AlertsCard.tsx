import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import {
  ALERT_KINDS,
  ALERT_TEXT_MAX,
  type AlertList,
  can,
  type Me,
  NewAlert,
  type PatientRecord,
} from '@vetora/contracts'
import { Button, Card, Dialog, EmptyState, Select, TextField, toast } from '@vetora/ui'
import { type ReactNode, useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { patientParams, patientQuery, refreshPatients } from '../api/patients'
import { uuidv7 } from '../ids'
import { ChangeProblem, useChanges } from './changes'
import { alertText } from './patient-facts'
import { rowActions, stacked } from './stacked'

type AlertsCardProps = { me: Me; patient: PatientRecord }

/**
 * The alerts that stand (#84; spec #83, story 4), set and cleared by anybody who handles the patient. They show beside
 * the name wherever the patient is met: this page, the visit, the Queue and the appointment.
 */
export function AlertsCard({ me, patient }: AlertsCardProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [adding, setAdding] = useState(false)
  const [clearing, setClearing] = useState<PatientRecord['alerts'][number]>()
  const keeps = can(me.practice.roles, 'keepAlerts')
  const changes = useChanges<AlertList>(
    (list) => {
      queryClient.setQueryData(patientQuery(me, patient.id).queryKey, (known) => known && { ...known, ...list })
      void refreshPatients(queryClient, me)
    },
    [409, 412],
  )
  const params = (alertId: string) => ({
    ...patientParams(me, patient.id),
    path: { ...patientParams(me, patient.id).path, alertId },
  })
  const failed = (
    <ChangeProblem
      problem={changes.problem}
      onReload={() => {
        setAdding(false)
        setClearing(undefined)
        void refreshPatients(queryClient, me)
      }}
    />
  )

  const set = async (alertId: string, body: NewAlert) => {
    const done = await changes.send(() =>
      api.PUT('/api/p/{practiceId}/patients/{patientId}/alerts/{alertId}', { params: params(alertId), body }),
    )
    if (!done) return
    toast({ title: t('toast.alert.set'), status: 'success' })
    setAdding(false)
  }
  const clear = async (alertId: string) => {
    const done = await changes.send(() =>
      api.POST('/api/p/{practiceId}/patients/{patientId}/alerts/{alertId}/clear', { params: params(alertId) }),
    )
    if (!done) return
    toast({ title: t('toast.alert.cleared'), status: 'success' })
    setClearing(undefined)
  }

  return (
    <Card
      title={t('alert.list')}
      actions={
        keeps ? (
          <Button
            variant="ghost"
            size="sm"
            icon="add"
            aria-label={t('alert.add')}
            onClick={() => {
              changes.clearProblem()
              setAdding(true)
            }}
          >
            {t('action.add')}
          </Button>
        ) : undefined
      }
    >
      {patient.alerts.length === 0 ? <EmptyState size="sm" title={t('empty.alerts.title')} /> : null}
      {patient.alerts.map((alert) => (
        <div key={alert.id} style={{ ...rowActions, alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{alertText(t, alert)}</span>
          {keeps ? (
            <Button
              variant="ghost"
              size="sm"
              icon="close"
              iconOnly
              aria-label={`${t('confirm.alertClear.button')}: ${alertText(t, alert)}`}
              onClick={() => {
                changes.clearProblem()
                setClearing(alert)
              }}
            >
              {t('confirm.alertClear.button')}
            </Button>
          ) : null}
        </div>
      ))}
      {adding ? (
        <AlertDialog failed={failed} sending={changes.sending} onSave={set} onClose={() => setAdding(false)} />
      ) : null}
      {clearing ? (
        <Dialog
          open
          size="sm"
          title={t('confirm.alertClear.title')}
          onClose={() => setClearing(undefined)}
          closeLabel={t('action.close')}
          footer={
            <>
              <Button onClick={() => setClearing(undefined)}>{t('confirm.alertClear.back')}</Button>
              <Button variant="danger" loading={changes.sending} onClick={() => void clear(clearing.id)}>
                {t('confirm.alertClear.button')}
              </Button>
            </>
          }
        >
          {failed}
          <p>{t('confirm.alertClear.body', { alert: alertText(t, clearing) })}</p>
        </Dialog>
      ) : null}
    </Card>
  )
}

type AlertDialogProps = {
  /** Why the last try was not saved. */
  failed: ReactNode
  sending: boolean
  /** Set it under the id made with the dialog, so a second try sets it once. */
  onSave: (id: string, alert: NewAlert) => Promise<void>
  onClose: () => void
}

function AlertDialog({ failed, sending, onSave, onClose }: AlertDialogProps) {
  const { t } = useTranslation()
  const formId = useId()
  const [id] = useState(uuidv7)
  const { control, handleSubmit, formState } = useForm<NewAlert>({
    resolver: zodResolver(NewAlert),
    defaultValues: { text: '' },
  })
  return (
    <Dialog
      open
      title={t('alert.add')}
      onClose={onClose}
      closeLabel={t('action.close')}
      dismissible={!formState.isDirty}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={sending}>
            {t('action.save')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate style={stacked} onSubmit={handleSubmit((alert) => onSave(id, alert))}>
        {failed}
        <Controller
          control={control}
          name="kind"
          render={({ field, fieldState }) => (
            <Select
              label={t('alert.kindTitle')}
              required
              placeholder={t('action.select')}
              {...field}
              value={field.value ?? ''}
              error={fieldState.error && t('field.alertKind')}
              options={ALERT_KINDS.map((kind) => ({ value: kind, label: t(`alert.kind.${kind}`) }))}
            />
          )}
        />
        <Controller
          control={control}
          name="text"
          render={({ field, fieldState }) => (
            <TextField
              label={t('alert.text')}
              hint={t('alert.textHint')}
              required
              autoComplete="off"
              maxLength={ALERT_TEXT_MAX}
              {...field}
              error={fieldState.error && t('field.alert')}
            />
          )}
        />
      </form>
    </Dialog>
  )
}
