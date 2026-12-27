import { useQuery, useQueryClient } from '@tanstack/react-query'
import { can, type Me, type NewPreventiveRecord, type PatientPreventive, type PatientRecord } from '@vetora/contracts'
import {
  Button,
  Card,
  Dialog,
  EmptyState,
  formatCount,
  formatDate,
  Skeleton,
  Timeline,
  type TimelineItem,
  toast,
} from '@vetora/ui'
import type { TFunction } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { patientParams, preventiveQuery } from '../api/patients'
import { administrationsKey } from '../api/prescriptions'
import { nameIn } from '../names'
import { nameOf } from '../products'
import { daysFrom, practiceToday } from '../time'
import { ChangeProblem, useChanges } from './changes'
import { ElsewhereDialog } from './ElsewhereDialog'
import { LoadProblem } from './load-problem'

type Vaccination = PatientPreventive['records'][number]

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
 * What was given elsewhere is added here from the passport, and a record made by mistake is taken off (#92).
 */
export function VaccinationsCard({ me, patient }: { me: Me; patient: PatientRecord }) {
  const { t, i18n } = useTranslation()
  const language = i18n.language
  const queryClient = useQueryClient()
  const query = preventiveQuery(me, patient.id)
  const preventive = useQuery(query)
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<Vaccination>()
  const changes = useChanges<PatientPreventive>(
    (answer) => {
      queryClient.setQueryData(query.queryKey, answer)
      // The visit it was given at shows what it was given under.
      void queryClient.invalidateQueries({ queryKey: administrationsKey(me) })
    },
    [404, 409],
  )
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
  const at = (recordId: string) => {
    const params = patientParams(me, patient.id)
    return { ...params, path: { ...params.path, recordId } }
  }
  const add = async (id: string, body: NewPreventiveRecord) => {
    const added = await changes.send(() =>
      api.PUT('/api/p/{practiceId}/patients/{patientId}/preventive/{recordId}', { params: at(id), body }),
    )
    if (!added) return
    toast({ title: t('toast.vaccination.added'), status: 'success' })
    setAdding(false)
  }
  const remove = async ({ id }: Vaccination) => {
    const removed = await changes.send(() =>
      api.POST('/api/p/{practiceId}/patients/{patientId}/preventive/{recordId}/remove', { params: at(id) }),
    )
    if (!removed) return
    toast({ title: t('toast.vaccination.removed'), status: 'success' })
    setRemoving(undefined)
  }
  const { roles } = me.practice
  const keeps = can(roles, 'keepDueList')
  /** What was given at a visit is taken off by whoever may give. */
  const removable = ({ source }: Vaccination) => can(roles, source.at === 'visit' ? 'give' : 'keepDueList')
  const failed = (onReload?: () => void) => (
    <ChangeProblem
      problem={changes.problem}
      onReload={() => {
        onReload?.()
        changes.clearProblem()
        void preventive.refetch()
      }}
    />
  )
  const labelOf = (record: Vaccination) => `${nameIn(record.protocol.name, language)}, ${formatDate(record.givenOn)}`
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
      action: removable(record) ? (
        <Button
          variant="ghost"
          size="sm"
          icon="close"
          iconOnly
          aria-label={`${t('confirm.vaccinationRemove.button')}: ${labelOf(record)}`}
          onClick={() => {
            changes.clearProblem()
            setRemoving(record)
          }}
        >
          {t('confirm.vaccinationRemove.button')}
        </Button>
      ) : undefined,
    })),
  ]
  return (
    <Card
      title={title}
      actions={
        keeps ? (
          <Button
            variant="ghost"
            size="sm"
            icon="add"
            onClick={() => {
              changes.clearProblem()
              setAdding(true)
            }}
          >
            {t('preventive.add')}
          </Button>
        ) : undefined
      }
    >
      {items.length === 0 ? (
        <EmptyState size="sm" icon="vaccines" title={t('empty.vaccinations.title')} />
      ) : (
        <Timeline label={title} items={items} />
      )}
      {adding ? (
        <ElsewhereDialog
          protocols={preventive.data.protocols}
          birthDate={patient.birthDate}
          today={today}
          failed={failed}
          sending={changes.sending}
          onSave={add}
          onClose={() => setAdding(false)}
        />
      ) : null}
      {removing ? (
        <Dialog
          open
          size="sm"
          title={t('confirm.vaccinationRemove.title')}
          onClose={() => setRemoving(undefined)}
          closeLabel={t('action.close')}
          footer={
            <>
              <Button onClick={() => setRemoving(undefined)}>{t('confirm.vaccinationRemove.back')}</Button>
              <Button variant="danger" loading={changes.sending} onClick={() => void remove(removing)}>
                {t('confirm.vaccinationRemove.button')}
              </Button>
            </>
          }
        >
          {failed()}
          <p>
            {t('confirm.vaccinationRemove.body', {
              name: nameIn(removing.protocol.name, language),
              date: formatDate(removing.givenOn),
            })}
          </p>
        </Dialog>
      ) : null}
    </Card>
  )
}

/** What was given and its batch, or that it was elsewhere with what the passport says. */
function sourceOf(t: TFunction, source: Vaccination['source'], language: string) {
  const batch = (number: string | null) => number && t('batch.numbered', { number })
  return source.at === 'visit'
    ? [nameOf(source, language), batch(source.batch.number)]
    : [t('preventive.elsewhere'), source.product, batch(source.batchNumber)]
}
