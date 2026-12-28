import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { can, type Me, type Queue } from '@vetora/contracts'
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  formatDuration,
  formatTime,
  Skeleton,
  Table,
  type TableColumn,
  toast,
} from '@vetora/ui'
import { Fragment, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { queueQuery, scheduleKey } from '../api/schedule'
import { fullName, nameIn } from '../names'
import { wallClock } from '../time'
import { weightIn } from '../units'
import { LoadProblem } from './load-problem'
import { useNow } from './now'
import { alertBadges } from './patient-facts'
import { names, rowActions, stacked } from './stacked'
import { settle, TurnProblem, useStartVisit } from './turns'
import { WeighDialog } from './WeighDialog'

type Arrival = Queue['arrivals'][number]

/**
 * The Queue (#81; spec #79, stories 8 to 10 and 12): who has come and is waiting, for whom, and since when, emergencies
 * first, with what to watch out for (#84). The animal is weighed from here, a vet starts the visit, and whoever left is taken out.
 */
export function QueueCard({ me }: { me: Me }) {
  const { t, i18n } = useTranslation()
  const queue = useQuery(queueQuery(me))
  const now = useNow()
  const start = useStartVisit(me)
  const [weighing, setWeighing] = useState<Arrival>()
  const [leaving, setLeaving] = useState<Arrival>()
  const weighs = can(me.practice.roles, 'recordWeight')
  const sees = can(me.practice.roles, 'conductEncounter')

  const columns: TableColumn<Arrival>[] = [
    {
      key: 'arrivedAt',
      header: t('queue.arrived'),
      render: ({ arrivedAt }) => (
        <>
          {formatTime(wallClock(arrivedAt, me.practice.timeZone))}
          <br />
          <small>
            {t('queue.waited', {
              duration: formatDuration(Math.max(0, Math.floor((now.getTime() - Date.parse(arrivedAt)) / 60_000))),
            })}
          </small>
        </>
      ),
    },
    {
      key: 'patient',
      header: t('visitsToday.patient'),
      render: ({ patient, client, kind, reason, appointment, weightKg }) => (
        <div style={names}>
          <Link className="vt-link" to="/patients/$patientId" params={{ patientId: patient.id }}>
            {patient.name}
          </Link>
          {weightKg === null ? null : ` · ${weightIn(t, weightKg)}`}{' '}
          {kind === 'emergency' ? (
            <Badge status="danger" icon="emergency">
              {t('queue.kind.emergency')}
            </Badge>
          ) : kind === 'walk_in' ? (
            <Badge>{t('queue.kind.walk_in')}</Badge>
          ) : null}
          {alertBadges(t, patient.alerts).map(({ label, status, icon }) => (
            <Fragment key={label}>
              {' '}
              <Badge className="vt-badge-wrap" status={status} icon={icon ?? 'warning'}>
                {label}
              </Badge>
            </Fragment>
          ))}
          <br />
          {fullName(client)}
          <br />
          <small>
            {[
              appointment
                ? `${formatTime(wallClock(appointment.startsAt, me.practice.timeZone))} ${nameIn(appointment.type, i18n.language)}`
                : '',
              reason,
            ]
              .filter(Boolean)
              .join(' · ')}
          </small>
        </div>
      ),
    },
    {
      key: 'veterinarian',
      header: t('queue.vet'),
      render: ({ veterinarian }) => veterinarian?.displayName ?? t('queue.anyVet'),
    },
    {
      key: 'actions',
      header: t('stock.actions'),
      render: (arrival) => (
        <div style={rowActions}>
          {sees ? (
            <Button
              size="sm"
              icon="stethoscope"
              disabled={start.isPending}
              loading={start.isPending && start.variables.arrivalId === arrival.id}
              aria-label={`${t('visit.start')}: ${arrival.patient.name}`}
              onClick={() => start.mutate({ arrivalId: arrival.id })}
            >
              {t('visit.start')}
            </Button>
          ) : null}
          {weighs ? (
            <Button
              size="sm"
              icon="monitor_weight"
              aria-label={`${t('queue.weigh')}: ${arrival.patient.name}`}
              onClick={() => setWeighing(arrival)}
            >
              {t('queue.weigh')}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            icon="logout"
            iconOnly
            aria-label={`${t('queue.leave')}: ${arrival.patient.name}`}
            onClick={() => setLeaving(arrival)}
          >
            {t('queue.leave')}
          </Button>
        </div>
      ),
    },
  ]
  return (
    <Card title={t('queue.title')} padding="none">
      <div aria-busy={queue.isPending || undefined}>
        <TurnProblem error={start.error} />
        {queue.isError ? <LoadProblem onRetry={() => void queue.refetch()} /> : null}
        {queue.isPending ? <Skeleton variant="block" lines={3} /> : null}
        {queue.data?.length === 0 ? (
          <EmptyState size="sm" icon="hourglass_empty" title={t('empty.queue.title')} />
        ) : null}
        {queue.data && queue.data.length > 0 ? (
          <Table caption={t('queue.title')} columns={columns} rows={queue.data} rowKey={({ id }) => id} />
        ) : null}
      </div>
      {weighing ? <WeighDialog me={me} arrival={weighing} onClose={() => setWeighing(undefined)} /> : null}
      {leaving ? <LeaveDialog me={me} arrival={leaving} onClose={() => setLeaving(undefined)} /> : null}
    </Card>
  )
}

/** Asks before somebody is taken out of the Queue, since the wait so far goes with it. */
function LeaveDialog({ me, arrival, onClose }: { me: Me; arrival: Arrival; onClose: () => void }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const leave = useMutation({
    mutationFn: async () => {
      const { response } = await api.POST('/api/p/{practiceId}/arrivals/{arrivalId}/leave', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, arrivalId: arrival.id } },
      })
      settle(response, 'leave')
    },
    onSuccess: () => {
      toast({ title: t('toast.queue.left'), status: 'success' })
      onClose()
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: scheduleKey(me) }),
  })
  return (
    <Dialog
      open
      size="sm"
      title={t('confirm.leave.title', { patient: arrival.patient.name })}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={onClose}>{t('confirm.leave.back')}</Button>
          <Button variant="primary" loading={leave.isPending} onClick={() => leave.mutate()}>
            {t('confirm.leave.button')}
          </Button>
        </>
      }
    >
      <div style={stacked}>
        <TurnProblem error={leave.error} />
        <p>{t('confirm.leave.body')}</p>
      </div>
    </Dialog>
  )
}
