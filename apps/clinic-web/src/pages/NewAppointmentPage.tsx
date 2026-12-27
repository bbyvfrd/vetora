import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { getRouteApi, useNavigate } from '@tanstack/react-router'
import type { AppointmentPlan, ScheduleSetup } from '@vetora/contracts'
import { Banner, Button, FormActions, PageBody, PageHeader, Skeleton, toast } from '@vetora/ui'
import { type MouseEvent, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { scheduleKey, scheduleSetupQuery } from '../api/schedule'
import { uuidv7 } from '../ids'
import { meQuery } from '../session'
import { practiceToday } from '../time'
import { AppointmentDrawer } from './AppointmentDrawer'
import { AppointmentForm } from './AppointmentForm'
import { LoadProblem } from './load-problem'
import { PatientPicker, type Picked } from './PatientPicker'
import { PickedPatient } from './PickedPatient'
import { usePicked } from './picked'

const route = getRouteApi('/_app/schedule/new')

/** Whose day a booking starts in: the one named, else the person's own when they are a vet, else the only vet there is. */
function firstVet({ veterinarians }: ScheduleSetup, named: string | undefined, meId: string): string {
  const known = [named, meId].find((id) => veterinarians.some((vet) => vet.id === id))
  return known ?? (veterinarians.length === 1 ? (veterinarians[0]?.id ?? '') : '')
}

/**
 * New appointment (#80; spec #79, story 1): whom it is for, found by phone or registered, then what it is. It opens on
 * the day, time and vet pressed on the Schedule, or for the patient whose page it was opened from. Booking goes under an id made with the page, so a second try books once.
 */
export function NewAppointmentPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const formId = useId()
  const { data: me } = useSuspenseQuery(meQuery)
  const { day, time, vet, patient } = route.useSearch()
  const setup = useQuery(scheduleSetupQuery(me))
  const { picked, pending, pick, unpick } = usePicked(me, patient)
  const [appointmentId] = useState(uuidv7)
  /** What an earlier try booked, whose answer was lost: said once the next one asks for something else. */
  const [earlier, setEarlier] = useState<'booked' | 'opened'>()

  const toSchedule = (shown = day) => navigate({ to: '/schedule', search: { day: shown } })
  const book = useMutation({
    mutationFn: ({ plan, whom }: { plan: AppointmentPlan; whom: Picked }) =>
      api.PUT('/api/p/{practiceId}/appointments/{appointmentId}', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, appointmentId } },
        body: { ...plan, clientId: whom.client.id, patientId: whom.patient.id },
      }),
  })

  return (
    <>
      <PageHeader
        title={t('schedule.newAppointment')}
        back={{
          label: t('schedule.title'),
          href: '/schedule',
          onClick: (event: MouseEvent) => {
            event.preventDefault()
            void toSchedule()
          },
        }}
      />
      <PageBody width="narrow">
        {picked ? (
          <PickedPatient picked={picked} onChange={unpick} />
        ) : pending ? (
          <Skeleton variant="block" lines={2} />
        ) : (
          <PatientPicker me={me} onPicked={pick} />
        )}
        {earlier ? (
          <Banner
            status="warning"
            title={t('error.booked.title')}
            action={{ label: t('error.booked.button'), onClick: () => setEarlier('opened') }}
          >
            {t('error.booked.body')}
          </Banner>
        ) : null}
        {setup.isError ? <LoadProblem onRetry={() => void setup.refetch()} /> : null}
        {picked && setup.isPending ? <Skeleton variant="block" lines={4} /> : null}
        {picked && setup.data ? (
          <AppointmentForm
            me={me}
            id={formId}
            setup={setup.data}
            defaults={{
              typeId: '',
              veterinarianId: firstVet(setup.data, vet, me.id),
              day: day ?? practiceToday(me.practice.timeZone),
              time: time ?? '',
              roomId: null,
              reason: '',
              notes: '',
            }}
            save={(plan) => book.mutateAsync({ plan, whom: picked })}
            onSaved={(plan) => {
              void queryClient.invalidateQueries({ queryKey: scheduleKey(me) })
              toast({ title: t('toast.appointment.booked'), status: 'success' })
              void toSchedule(plan.day)
            }}
            onTaken={() => setEarlier('booked')}
          />
        ) : null}
      </PageBody>
      {picked && setup.data ? (
        <FormActions>
          <Button onClick={() => void toSchedule()}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={book.isPending}>
            {t('appointment.book')}
          </Button>
        </FormActions>
      ) : null}
      {earlier === 'opened' ? (
        <AppointmentDrawer me={me} appointmentId={appointmentId} onClose={() => void toSchedule()} />
      ) : null}
    </>
  )
}
