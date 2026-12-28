import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { can, type Me, type VisitsToday } from '@vetora/contracts'
import { Badge, Card, EmptyState, formatTime, Skeleton, Table } from '@vetora/ui'
import { useTranslation } from 'react-i18next'
import { visitsTodayQuery } from '../api/visits'
import { fullName } from '../names'
import { wallClock } from '../time'
import { InvoiceBadge } from './invoice-state'
import { LoadProblem } from './load-problem'
import { names } from './stacked'

/**
 * Visits today (spec #18, "Web app"; story 28): the day's visits at the person's location, newest first, each with its
 * patient, client, vet, the time it started in the practice's clock and whether it is a draft or completed and its
 * invoice's state, a draft or unpaid (#25), partly paid or paid (#26; story 69), a row opening the visit (#22). A
 * groomer reads none of it (story 72) and sees the empty card.
 */

type Row = VisitsToday['visits'][number]

export function VisitsTodayCard({ me }: { me: Me }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const reads = can(me.practice.roles, 'readRecords')
  const visits = useQuery({ ...visitsTodayQuery(me), enabled: reads })

  const columns = [
    {
      key: 'startedAt',
      header: t('visitsToday.time'),
      numeric: true,
      render: (row: Row) => formatTime(wallClock(row.startedAt, me.practice.timeZone)),
    },
    { key: 'patient', header: t('visitsToday.patient'), render: (row: Row) => row.patient.name },
    {
      key: 'client',
      header: t('visitsToday.client'),
      render: (row: Row) => <div style={names}>{fullName(row.client)}</div>,
    },
    { key: 'vet', header: t('visitsToday.vet'), render: (row: Row) => row.veterinarian.displayName },
    {
      key: 'status',
      header: t('visitsToday.status'),
      render: (row: Row) =>
        row.status === 'finalised' ? (
          <Badge status="success" icon="check_circle">
            {t('visit.status.finalised')}
          </Badge>
        ) : (
          <Badge>{t('visit.status.draft')}</Badge>
        ),
    },
    {
      key: 'invoice',
      header: t('visitsToday.invoice'),
      // An empty cell until the visit has an invoice: nothing to say yet, and no word for it in the glossary.
      render: (row: Row) => (row.invoice === 'none' ? null : <InvoiceBadge state={row.invoice} />),
    },
  ]

  return (
    <Card title={t('visitsToday.title')} padding="none">
      <div aria-busy={(reads && visits.isPending) || undefined}>
        {visits.isError ? <LoadProblem onRetry={() => void visits.refetch()} /> : null}
        {reads && visits.isPending ? <Skeleton variant="block" lines={3} /> : null}
        {!reads || visits.data?.visits.length === 0 ? (
          <EmptyState size="sm" icon="stethoscope" title={t('empty.visitsToday.title')} />
        ) : null}
        {visits.data && visits.data.visits.length > 0 ? (
          <Table
            caption={t('visitsToday.title')}
            columns={columns}
            rows={visits.data.visits}
            rowKey={(row: Row) => row.id}
            onRowClick={(row: Row) => void navigate({ to: '/visits/$visitId', params: { visitId: row.id } })}
          />
        ) : null}
      </div>
    </Card>
  )
}
