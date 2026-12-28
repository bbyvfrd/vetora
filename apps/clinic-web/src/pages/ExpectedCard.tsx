import { useQuery } from '@tanstack/react-query'
import { type AppointmentSummary, can, isExpected, type Me } from '@vetora/contracts'
import { Button, Card, EmptyState, formatTime, Skeleton, Table, type TableColumn } from '@vetora/ui'
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { appointmentsQuery } from '../api/schedule'
import { fullName, nameIn } from '../names'
import { wallClock } from '../time'
import { LoadProblem } from './load-problem'
import { useToday } from './now'
import { names } from './stacked'
import { TurnProblem, useCheckIn, useStartVisit } from './turns'

/** Layout glue: the name in line with what stands under it, and a long one on several lines. */
const flush: CSSProperties = {
  marginInlineStart: 'calc(-1 * var(--space-2))',
  height: 'auto',
  textAlign: 'start',
  whiteSpace: 'normal',
}

/**
 * The day's appointments nobody has arrived for yet (#81; spec #79, stories 7 and 11), by time, late ones first of all:
 * each is checked in from here, a house call started by its vet, and opened by the patient's name.
 */
export function ExpectedCard({ me, onOpen }: { me: Me; onOpen: (appointmentId: string) => void }) {
  const { t, i18n } = useTranslation()
  const today = useToday(me)
  const read = useQuery(appointmentsQuery(me, today, today))
  const checkIn = useCheckIn(me)
  const start = useStartVisit(me)
  const expected = read.data?.filter(({ status }) => isExpected(status))
  const busy = checkIn.isPending || start.isPending

  const columns: TableColumn<AppointmentSummary>[] = [
    {
      key: 'startsAt',
      header: t('visitsToday.time'),
      render: ({ startsAt }) => formatTime(wallClock(startsAt, me.practice.timeZone)),
    },
    {
      key: 'patient',
      header: t('visitsToday.patient'),
      render: ({ id, patient, client, type, reason }) => (
        <div style={names}>
          <Button variant="ghost" size="sm" style={flush} onClick={() => onOpen(id)}>
            {patient.name}
          </Button>
          <br />
          {fullName(client)}
          <br />
          <small>{[nameIn(type.name, i18n.language), reason].filter(Boolean).join(' · ')}</small>
        </div>
      ),
    },
    { key: 'vet', header: t('visitsToday.vet'), render: ({ veterinarian }) => veterinarian.displayName },
    {
      key: 'actions',
      header: t('stock.actions'),
      render: ({ id, patient, type }) =>
        !type.houseCall ? (
          <Button
            size="sm"
            disabled={busy}
            loading={checkIn.isPending && checkIn.variables === id}
            aria-label={`${t('queue.checkIn')}: ${patient.name}`}
            onClick={() => checkIn.mutate(id)}
          >
            {t('queue.checkIn')}
          </Button>
        ) : can(me.practice.roles, 'conductEncounter') ? (
          <Button
            size="sm"
            icon="stethoscope"
            disabled={busy}
            loading={start.isPending && start.variables.appointmentId === id}
            aria-label={`${t('visit.start')}: ${patient.name}`}
            onClick={() => start.mutate({ appointmentId: id })}
          >
            {t('visit.start')}
          </Button>
        ) : null,
    },
  ]
  return (
    <Card title={t('queue.expected')} padding="none">
      <div aria-busy={read.isPending || undefined}>
        <TurnProblem error={checkIn.error ?? start.error} />
        {read.isError ? <LoadProblem onRetry={() => void read.refetch()} /> : null}
        {read.isPending ? <Skeleton variant="block" lines={3} /> : null}
        {expected?.length === 0 ? <EmptyState size="sm" icon="event" title={t('empty.expected.title')} /> : null}
        {expected && expected.length > 0 ? (
          <Table caption={t('queue.expected')} columns={columns} rows={expected} rowKey={({ id }) => id} />
        ) : null}
      </div>
    </Card>
  )
}
