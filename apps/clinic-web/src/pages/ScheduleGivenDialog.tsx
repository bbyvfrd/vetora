import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { type Administration, type Me, ScheduledGiving, type Visit, type VisitAdministrations } from '@vetora/contracts'
import { Button, Dialog, Skeleton, toast } from '@vetora/ui'
import { useId } from 'react'
import { FormProvider, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { preventiveQuery } from '../api/patients'
import { practiceParams } from '../api/practice'
import { administrationsQuery } from '../api/prescriptions'
import { nameOf } from '../products'
import { dayOf } from '../time'
import { ChangeProblem, useChanges } from './changes'
import { LoadProblem } from './load-problem'
import { proposedFor, ScheduleFields, ScheduleValues, scheduleOf } from './schedule-fields'
import { stacked } from './stacked'

const Fields = ScheduleValues.extend({ protocolId: ScheduledGiving.shape.protocolId })

type ScheduleGivenDialogProps = { me: Me; visit: Visit; item: Administration; onClose: () => void }

/** Record something given before as the vaccination or the treatment it was, as of the day it was given (#92). */
export function ScheduleGivenDialog({ me, visit, item, onClose }: ScheduleGivenDialogProps) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const { patient } = visit
  const given = administrationsQuery(me, visit.id)
  const query = preventiveQuery(me, patient.id)
  const preventive = useQuery(query)
  const changes = useChanges<VisitAdministrations>(
    ({ administrations }) => {
      queryClient.setQueryData(given.queryKey, administrations)
      void queryClient.invalidateQueries({ queryKey: query.queryKey })
    },
    [404, 409],
  )
  const protocols = preventive.data?.protocols ?? []
  const givenOn = dayOf(item.givenAt, me.practice.timeZone)
  const usual = protocols.find(({ productIds }) => productIds.includes(item.productId))?.id ?? ''
  const form = useForm<ScheduleValues>({
    resolver: zodResolver(Fields),
    mode: 'onTouched',
    defaultValues: { protocolId: '', nextDueOn: '' },
    // What the product went under last, once it is read.
    values: { protocolId: usual, nextDueOn: proposedFor(protocols, usual, patient.birthDate, givenOn) },
    resetOptions: { keepDirtyValues: true },
  })
  const save = async (values: ScheduleValues) => {
    const body = scheduleOf(values)
    if (!body) return
    const path = { practiceId: me.practice.id, visitId: visit.id, administrationId: item.id }
    const saved = await changes.send(() =>
      api.PUT('/api/p/{practiceId}/visits/{visitId}/administrations/{administrationId}/schedule', {
        params: { ...practiceParams(me), path },
        body,
      }),
    )
    if (!saved) return
    toast({ title: t('toast.vaccination.scheduled'), status: 'success' })
    onClose()
  }
  return (
    <Dialog
      open
      size="sm"
      title={t('preventive.schedule')}
      onClose={onClose}
      closeLabel={t('action.close')}
      dismissible={!form.formState.isDirty}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            loading={changes.sending}
            disabled={!preventive.data || changes.problem === 'conflict'}
          >
            {t('action.save')}
          </Button>
        </>
      }
    >
      <FormProvider {...form}>
        <form id={formId} noValidate style={stacked} onSubmit={form.handleSubmit(save)}>
          <ChangeProblem
            problem={changes.problem}
            onReload={() => {
              // Recorded or taken away meanwhile: the table says which, and offers it again if it still can be.
              void queryClient.invalidateQueries({ queryKey: given.queryKey })
              onClose()
            }}
          />
          <p>{nameOf(item, i18n.language)}</p>
          {preventive.isError ? <LoadProblem onRetry={() => void preventive.refetch()} /> : null}
          {preventive.isPending ? <Skeleton variant="block" lines={2} /> : null}
          {preventive.data ? (
            <ScheduleFields protocols={protocols} birthDate={patient.birthDate} givenOn={givenOn} required />
          ) : null}
        </form>
      </FormProvider>
    </Dialog>
  )
}
