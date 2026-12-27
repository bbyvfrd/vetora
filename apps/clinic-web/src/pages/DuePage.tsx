import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { can, type DueList, type Me } from '@vetora/contracts'
import {
  Badge,
  Button,
  EmptyState,
  FilterBar,
  formatDate,
  formatPhone,
  PageBody,
  PageHeader,
  Select,
  Skeleton,
  Table,
  type TableColumn,
  toast,
} from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { dueQuery } from '../api/due'
import { fullName, nameIn } from '../names'
import { meQuery } from '../session'
import { dayOf, daysAfter, wallClock } from '../time'
import { DueOutcomeDialog } from './DueOutcomeDialog'
import { bookedFor, dueName, dueStatus, SOON_DAYS } from './due-item'
import { LivePaused } from './live-paused'
import { LoadProblem } from './load-problem'
import { useToday } from './now'

type Due = DueList['items'][number]

/** How far back the list looks for what is overdue, in days: what is older stays on the patient's page. */
const PERIODS = { quarter: 90, year: 365 } as const
type Period = keyof typeof PERIODS

/**
 * The due list (#93; spec #90, stories 7 to 9): the animals overdue or due in the next 30 days, by date, each with whom
 * to call. What came of the call is recorded here, and an appointment is booked from here; both show who did it.
 */
export function DuePage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { data: me } = useSuspenseQuery(meQuery)
  const today = useToday(me)
  const [period, setPeriod] = useState<Period>('quarter')
  const [recording, setRecording] = useState<Due>()
  const due = useQuery(dueQuery(me, daysAfter(today, -PERIODS[period]), daysAfter(today, SOON_DAYS)))
  const nameOf = (item: Due) => dueName(t, item, i18n.language)
  const book = ({ id, patient, dueOn }: Due) =>
    navigate({ to: '/schedule/new', search: { patient: patient.id, due: id, day: dueOn > today ? dueOn : today } })

  const columns: TableColumn<Due>[] = [
    {
      key: 'patient',
      header: t('visitsToday.patient'),
      render: ({ patient }) => (
        <>
          <Link className="vt-link" to="/patients/$patientId" params={{ patientId: patient.id }}>
            {patient.name}
          </Link>
          <div className="caption">{nameIn(patient.species, i18n.language)}</div>
        </>
      ),
    },
    {
      key: 'what',
      header: t('due.what'),
      render: (item) => (
        <>
          {nameOf(item)}
          {item.recheck?.reason ? <div className="caption">{item.recheck.reason}</div> : null}
        </>
      ),
    },
    {
      key: 'dueOn',
      header: t('due.on'),
      render: ({ dueOn }) => {
        const { status, statusLabel } = dueStatus(t, dueOn, today)
        return (
          <>
            {formatDate(dueOn)}
            {statusLabel ? (
              <div>
                <Badge status={status}>{statusLabel}</Badge>
              </div>
            ) : null}
          </>
        )
      },
    },
    { key: 'client', header: t('patient.owner'), render: ({ client }) => <Owner client={client} /> },
    { key: 'status', header: t('visitsToday.status'), render: (item) => <Standing me={me} item={item} /> },
    {
      key: 'actions',
      header: t('stock.actions'),
      render: (item) => {
        // Once booked, what becomes of it is the appointment's to say.
        if (item.status === 'booked') return null
        const what = `${item.patient.name}, ${nameOf(item)}`
        return (
          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <Button size="sm" aria-label={`${t('appointment.book')}: ${what}`} onClick={() => void book(item)}>
              {t('appointment.book')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`${t('due.record')}: ${what}`}
              onClick={() => setRecording(item)}
            >
              {t('due.record')}
            </Button>
          </div>
        )
      },
    },
  ]
  return (
    <>
      <PageHeader
        title={t('due.title')}
        subtitle={t('due.subtitle')}
        actions={
          can(me.practice.roles, 'keepProtocols') ? (
            <Button onClick={() => void navigate({ to: '/due/protocols' })}>{t('protocol.title')}</Button>
          ) : undefined
        }
      />
      <PageBody>
        <LivePaused me={me} />
        <FilterBar label={t('due.title')}>
          <Select
            label={t('due.overdueFor')}
            value={period}
            onChange={(event) => setPeriod(event.target.value as Period)}
            options={(Object.keys(PERIODS) as Period[]).map((value) => ({ value, label: t(`due.period.${value}`) }))}
          />
        </FilterBar>
        {due.isError ? <LoadProblem onRetry={() => void due.refetch()} /> : null}
        <div aria-busy={due.isPending || undefined}>
          {due.isPending ? <Skeleton variant="block" lines={6} /> : null}
          {due.data?.length === 0 ? <EmptyState icon="vaccines" title={t('empty.due.title')} /> : null}
          {due.data?.length ? (
            <Table caption={t('due.title')} columns={columns} rows={due.data} rowKey={({ id }) => id} />
          ) : null}
        </div>
      </PageBody>
      {recording ? (
        <DueOutcomeDialog me={me} item={recording} name={nameOf(recording)} onClose={() => setRecording(undefined)} />
      ) : null}
    </>
  )
}

/** Whom to call: their number is copied into whatever they are called or written to from (OPEN-9). */
function Owner({ client }: { client: Due['client'] }) {
  const { t } = useTranslation()
  const { phone } = client
  const copy = async (number: string) => {
    try {
      await navigator.clipboard.writeText(number)
      toast({ title: t('toast.phone.copied'), status: 'success' })
    } catch {
      toast({ title: t('toast.phone.notCopied'), status: 'danger' })
    }
  }
  return (
    <>
      <Link className="vt-link" to="/clients/$clientId" params={{ clientId: client.id }}>
        {fullName(client)}
      </Link>
      {phone ? (
        <div style={{ display: 'flex', alignItems: 'center', whiteSpace: 'nowrap' }}>
          {formatPhone(phone)}
          <Button
            variant="ghost"
            size="sm"
            icon="content_copy"
            iconOnly
            aria-label={`${t('due.copyPhone')}: ${fullName(client)}`}
            onClick={() => void copy(formatPhone(phone))}
          >
            {t('due.copyPhone')}
          </Button>
        </div>
      ) : null}
    </>
  )
}

const BADGES = { due: 'neutral', again: 'warning', contacted: 'info', booked: 'success' } as const

/** What was done about it: who said so, when, and their note; or when it is booked for. */
function Standing({ me, item: { status, appointment, handled } }: { me: Me; item: Due }) {
  const { t } = useTranslation()
  const { timeZone } = me.practice
  // Due though somebody booked it: the appointment was cancelled, missed, or over without it.
  const standing = status === 'due' && handled ? 'again' : status
  return (
    <>
      <Badge status={BADGES[standing]}>{t(`due.status.${standing}`)}</Badge>
      {appointment ? (
        <div className="caption">
          <Link className="vt-link" to="/schedule" search={{ day: dayOf(appointment.startsAt, timeZone) }}>
            {bookedFor(me, appointment)}
          </Link>
        </div>
      ) : null}
      {status !== 'booked' && handled ? (
        <div className="caption">
          {[handled.by.displayName, formatDate(wallClock(handled.at, timeZone)), handled.note]
            .filter(Boolean)
            .join(' · ')}
        </div>
      ) : null}
    </>
  )
}
