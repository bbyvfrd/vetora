import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  type Appointment,
  type AppointmentPlan,
  type AppointmentVersion,
  can,
  isExpected,
  type Me,
  versionTag,
} from '@vetora/contracts'
import {
  Button,
  DetailList,
  Dialog,
  Drawer,
  formatDate,
  formatPhone,
  formatTime,
  PatientHeader,
  Skeleton,
  toast,
} from '@vetora/ui'
import { type MouseEvent, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { refreshPatients } from '../api/patients'
import { practiceParams } from '../api/practice'
import { appointmentQuery, scheduleSetupQuery } from '../api/schedule'
import { fullName, nameIn } from '../names'
import { dayOf, practiceToday, wallClock } from '../time'
import { AppointmentForm } from './AppointmentForm'
import { AppointmentBadge } from './appointment-status'
import { ChangeProblem, useChanges } from './changes'
import { LoadProblem } from './load-problem'
import { alertBadges } from './patient-facts'
import { rowActions, stacked } from './stacked'
import { TurnProblem, useCheckIn, useStartVisit } from './turns'

type AppointmentDrawerProps = { me: Me; appointmentId: string; onClose: () => void }

/**
 * An appointment opened from the Schedule or from Today (#80, #81; spec #79, stories 4, 5, 7, 10 and 11): whom and what
 * it is, and what can be done to it as it stands. Changes go against the version shown, so a colleague's is never
 * written over.
 */
export function AppointmentDrawer({ me, appointmentId, onClose }: AppointmentDrawerProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const appointment = useQuery(appointmentQuery(me, appointmentId))
  const [replanning, setReplanning] = useState(false)
  const reload = () => refreshPatients(queryClient, me)
  const { data } = appointment

  if (data && replanning && isExpected(data.status)) {
    return <Reschedule me={me} appointment={data} onDone={() => setReplanning(false)} onReload={reload} />
  }
  if (data) {
    return (
      <Opened me={me} appointment={data} onClose={onClose} onReschedule={() => setReplanning(true)} onReload={reload} />
    )
  }
  return (
    <Drawer open title={t('appointment.title')} onClose={onClose} closeLabel={t('action.close')}>
      <section aria-label={t('appointment.title')} aria-busy={appointment.isPending || undefined}>
        {appointment.isError ? <LoadProblem onRetry={() => void appointment.refetch()} /> : null}
        {appointment.isPending ? <Skeleton variant="block" lines={5} /> : null}
      </section>
    </Drawer>
  )
}

/** The path and headers of a change to an appointment, made against the version shown. */
const changeParams = (me: Me, { id, version }: Pick<Appointment, 'id' | 'version'>) => ({
  path: { practiceId: me.practice.id, appointmentId: id },
  header: { ...practiceParams(me).header, 'if-match': versionTag(version) },
})

type OpenedProps = {
  me: Me
  appointment: Appointment
  onClose: () => void
  onReschedule: () => void
  onReload: () => Promise<unknown>
}

function Opened({ me, appointment, onClose, onReschedule, onReload }: OpenedProps) {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const changes = useChanges<AppointmentVersion>(() => void onReload(), [409, 412])
  const [cancelling, setCancelling] = useState(false)
  const checkIn = useCheckIn(me)
  const start = useStartVisit(me)
  const { status, patient, client, type, startsAt, endsAt, arrivalId, visitId } = appointment
  const clock = (instant: string) => wallClock(instant, me.practice.timeZone)
  const expected = isExpected(status)
  // Another day's is rescheduled first.
  const due = expected && dayOf(startsAt, me.practice.timeZone) === practiceToday(me.practice.timeZone)
  const sees = can(me.practice.roles, 'conductEncounter')
  const params = changeParams(me, appointment)
  const busy = changes.sending || checkIn.isPending || start.isPending

  const confirm = async () => {
    const done = await changes.send(() =>
      api.POST('/api/p/{practiceId}/appointments/{appointmentId}/confirm', { params }),
    )
    if (done) toast({ title: t('toast.appointment.confirmed'), status: 'success' })
  }
  const missed = async () => {
    const done = await changes.send(() =>
      api.POST('/api/p/{practiceId}/appointments/{appointmentId}/no-show', { params }),
    )
    if (done) toast({ title: t('toast.appointment.noShow'), status: 'success' })
  }
  const cancel = async () => {
    const done = await changes.send(() =>
      api.POST('/api/p/{practiceId}/appointments/{appointmentId}/cancel', { params }),
    )
    setCancelling(false)
    if (!done) return
    toast({ title: t('toast.appointment.cancelled'), status: 'success' })
    onClose()
  }

  /** What happens next: they arrive, the vet sees them, or the visit is opened. */
  const turn = arrivalId ? { arrivalId } : due && type.houseCall ? { appointmentId: appointment.id } : undefined
  const next = visitId ? (
    <Button variant="primary" onClick={() => void navigate({ to: '/visits/$visitId', params: { visitId } })}>
      {t('appointment.openVisit')}
    </Button>
  ) : turn && sees ? (
    <Button
      variant="primary"
      icon="stethoscope"
      disabled={busy}
      loading={start.isPending}
      onClick={() => start.mutate(turn)}
    >
      {t('visit.start')}
    </Button>
  ) : due && !type.houseCall ? (
    <Button
      variant="primary"
      disabled={busy}
      loading={checkIn.isPending}
      onClick={() => checkIn.mutate(appointment.id)}
    >
      {t('queue.checkIn')}
    </Button>
  ) : null

  return (
    <>
      <Drawer
        open
        title={t('appointment.title')}
        subtitle={`${formatDate(clock(startsAt), { style: 'weekday' })}, ${formatTime(clock(startsAt))}–${formatTime(clock(endsAt))}`}
        onClose={onClose}
        closeLabel={t('action.close')}
        footer={
          <>
            {expected ? (
              <Button disabled={busy} onClick={onReschedule}>
                {t('appointment.reschedule')}
              </Button>
            ) : null}
            {next}
          </>
        }
      >
        <div style={stacked}>
          <ChangeProblem
            problem={changes.problem}
            onReload={() => {
              changes.clearProblem()
              void onReload()
            }}
          />
          <TurnProblem error={checkIn.error ?? start.error} />
          <PatientHeader
            size="sm"
            name={patient.name}
            alerts={alertBadges(t, patient.alerts)}
            facts={[
              { label: t('patient.species'), value: nameIn(patient.species, i18n.language) },
              ...(patient.breed ? [{ label: t('patient.breed'), value: nameIn(patient.breed, i18n.language) }] : []),
            ]}
            owner={{
              label: t('visit.owner'),
              name: fullName(client),
              href: `/clients/${client.id}`,
              onClick: (event: MouseEvent) => {
                event.preventDefault()
                void navigate({ to: '/clients/$clientId', params: { clientId: client.id } })
              },
              phone: client.phone ? formatPhone(client.phone) : undefined,
            }}
          />
          <Link className="vt-link" to="/patients/$patientId" params={{ patientId: patient.id }}>
            {t('patient.open')}
          </Link>
          <DetailList
            items={[
              { label: t('visitsToday.status'), value: <AppointmentBadge status={status} /> },
              { label: t('appointment.type'), value: nameIn(type.name, i18n.language) },
              { label: t('appointment.vet'), value: appointment.veterinarian.displayName },
              { label: t('appointment.room'), value: appointment.room?.name },
              { label: t('visit.section.reasonForVisit'), value: appointment.reason },
              { label: t('appointment.notes'), value: appointment.notes },
            ]}
          />
          {expected ? (
            <div style={rowActions}>
              {status === 'unconfirmed' ? (
                <Button size="sm" icon="event_available" disabled={busy} onClick={() => void confirm()}>
                  {t('appointment.confirm')}
                </Button>
              ) : null}
              {/* Nobody is late before their time. */}
              {Date.parse(startsAt) <= Date.now() ? (
                <Button size="sm" icon="event_busy" disabled={busy} onClick={() => void missed()}>
                  {t('appointment.noShow')}
                </Button>
              ) : null}
              <Button size="sm" icon="cancel" disabled={busy} onClick={() => setCancelling(true)}>
                {t('confirm.appointmentCancel.button')}
              </Button>
            </div>
          ) : null}
        </div>
      </Drawer>
      {cancelling ? (
        <Dialog
          open
          size="sm"
          title={t('confirm.appointmentCancel.title')}
          onClose={() => setCancelling(false)}
          closeLabel={t('action.close')}
          footer={
            <>
              <Button onClick={() => setCancelling(false)}>{t('confirm.appointmentCancel.back')}</Button>
              <Button variant="danger" loading={changes.sending} onClick={() => void cancel()}>
                {t('confirm.appointmentCancel.button')}
              </Button>
            </>
          }
        >
          <p>{t('confirm.appointmentCancel.body')}</p>
        </Dialog>
      ) : null}
    </>
  )
}

type RescheduleProps = { me: Me; appointment: Appointment; onDone: () => void; onReload: () => Promise<unknown> }

/** The same form an appointment is booked with, on what it is now. */
function Reschedule({ me, appointment, onDone, onReload }: RescheduleProps) {
  const { t } = useTranslation()
  const formId = useId()
  const setup = useQuery(scheduleSetupQuery(me))
  // As it was when the form opened: read again behind it, the version it is saved against stays the one that was seen.
  const [seen] = useState(appointment)
  const { timeZone } = me.practice
  const move = useMutation({
    mutationFn: (body: AppointmentPlan) =>
      api.PUT('/api/p/{practiceId}/appointments/{appointmentId}/plan', { params: changeParams(me, seen), body }),
  })
  return (
    <Drawer
      open
      size="lg"
      title={t('appointment.reschedule')}
      subtitle={`${seen.patient.name} · ${fullName(seen.client)}`}
      onClose={onDone}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={onDone}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} disabled={!setup.data} loading={move.isPending}>
            {t('action.save')}
          </Button>
        </>
      }
    >
      {setup.isError ? <LoadProblem onRetry={() => void setup.refetch()} /> : null}
      {setup.isPending ? <Skeleton variant="block" lines={5} /> : null}
      {setup.data ? (
        <AppointmentForm
          me={me}
          id={formId}
          setup={setup.data}
          defaults={{
            typeId: seen.type.id,
            // A vet who has left cannot be kept: somebody else is chosen.
            veterinarianId: setup.data.veterinarians.some(({ id }) => id === seen.veterinarian.id)
              ? seen.veterinarian.id
              : '',
            day: dayOf(seen.startsAt, timeZone),
            time: formatTime(wallClock(seen.startsAt, timeZone)),
            roomId: seen.room?.id ?? null,
            reason: seen.reason,
            notes: seen.notes,
          }}
          save={move.mutateAsync}
          onSaved={() => {
            toast({ title: t('toast.appointment.moved'), status: 'success' })
            void onReload()
            onDone()
          }}
          onReload={() => {
            void onReload()
            onDone()
          }}
        />
      ) : null}
    </Drawer>
  )
}
