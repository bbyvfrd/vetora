import { useQuery } from '@tanstack/react-query'
import type { Me, PatientPreventive, PatientRecord } from '@vetora/contracts'
import { Card, EmptyState, formatCount, formatDate, Skeleton, Timeline, type TimelineItem } from '@vetora/ui'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { preventiveQuery } from '../api/patients'
import { nameIn } from '../names'
import { nameOf } from '../products'
import { daysFrom, practiceToday } from '../time'
import { LoadProblem } from './load-problem'

/** Something due within so many days is said to be. */
const SOON_DAYS = 30

/** How near a due day is, as a badge says it; nothing while it is far. */
export function dueStatus(t: TFunction, dueOn: string, today: string): Pick<TimelineItem, 'status' | 'statusLabel'> {
  const left = daysFrom(today, dueOn)
  const days = formatCount(Math.abs(left), t('count.day', { returnObjects: true }))
  if (left < 0) return { status: 'danger', statusLabel: t('preventive.overdue', { days }) }
  if (left === 0) return { status: 'warning', statusLabel: t('preventive.dueToday') }
  return left <= SOON_DAYS ? { status: 'warning', statusLabel: t('preventive.dueIn', { days }) } : {}
}

/**
 * A patient's vaccinations, dewormings and parasite treatments (#91; spec #90, story 3; ADR 0017): what is due first,
 * then what was given, the last first, with its product, batch and who recorded it. Nothing is due for the dead (PT-4).
 */
export function VaccinationsCard({ me, patient }: { me: Me; patient: PatientRecord }) {
  const { t, i18n } = useTranslation()
  const language = i18n.language
  const preventive = useQuery(preventiveQuery(me, patient.id))
  const title = t('patient.vaccinations')
  if (!preventive.data) {
    return (
      <Card title={title}>
        {preventive.isError ? (
          <LoadProblem onRetry={() => void preventive.refetch()} />
        ) : (
          <Skeleton variant="block" lines={4} />
        )}
      </Card>
    )
  }
  const { records } = preventive.data
  const due = patient.lifeStatus === 'alive' ? preventive.data.due : []
  const today = practiceToday(me.practice.timeZone)
  const items: TimelineItem[] = [
    ...due.map(({ id, protocol, dueOn }) => ({
      id,
      title: nameIn(protocol.name, language),
      date: formatDate(dueOn),
      upcoming: true,
      ...dueStatus(t, dueOn, today),
    })),
    ...records.map((record) => ({
      id: record.id,
      title: nameIn(record.protocol.name, language),
      date: formatDate(record.givenOn),
      detail: [
        ...sourceOf(t, record.source, language),
        record.recordedBy.displayName,
        record.nextDueOn && t('preventive.nextDueOn', { date: formatDate(record.nextDueOn) }),
      ]
        .filter(Boolean)
        .join(' · '),
    })),
  ]
  return (
    <Card title={title}>
      {items.length === 0 ? (
        <EmptyState size="sm" icon="vaccines" title={t('empty.vaccinations.title')} />
      ) : (
        <Timeline label={title} items={items} />
      )}
    </Card>
  )
}

/** What was given and its batch, or that it was elsewhere with what the passport says. */
function sourceOf(t: TFunction, source: PatientPreventive['records'][number]['source'], language: string) {
  const batch = (number: string | null) => number && t('batch.numbered', { number })
  return source.at === 'visit'
    ? [nameOf(source, language), batch(source.batch.number)]
    : [t('preventive.elsewhere'), source.product, batch(source.batchNumber)]
}
