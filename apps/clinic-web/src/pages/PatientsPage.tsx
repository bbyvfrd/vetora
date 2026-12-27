import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { PATIENTS_FOUND_MAX, PatientSearch, type PatientsFound } from '@vetora/contracts'
import {
  Badge,
  compareText,
  EmptyState,
  FilterBar,
  formatDate,
  formatNumber,
  formatPhone,
  PageBody,
  PageHeader,
  Skeleton,
  Table,
  type TableColumn,
  TextField,
} from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { patientsQuery } from '../api/patients'
import { fullName, nameIn } from '../names'
import { meQuery } from '../session'
import { wallClock } from '../time'
import { LoadProblem } from './load-problem'
import { useSettled } from './settled'

type Row = PatientsFound['patients'][number]

/**
 * Patients (#84; spec #83, story 1): the ones seen last, then those a name, an owner, a phone or a microchip finds, the
 * dead too, a row opening the patient's page. The search runs once typing pauses, and the text travels in the request's
 * body, never in an address.
 */
export function PatientsPage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { data: me } = useSuspenseQuery(meQuery)
  const [typed, setTyped] = useState('')
  const text = useSettled(typed.trim())
  const patients = useQuery(patientsQuery(me, text))
  // Those seen last come in that order, and whom a text finds in the database's order of names.
  const found = patients.data?.patients ?? []
  const rows = text === '' ? found : found.toSorted((a, b) => compareText(a.name, b.name))
  const title = text === '' ? t('patients.seenLast') : t('patients.found')

  const columns: TableColumn<Row>[] = [
    {
      key: 'patient',
      header: t('visitsToday.patient'),
      render: ({ name, species, breed, lifeStatus }) => (
        <>
          <strong>{name}</strong> {lifeStatus === 'deceased' ? <Badge>{t('patient.deceased')}</Badge> : null}
          <br />
          <small>{[species, breed].flatMap((names) => (names ? nameIn(names, i18n.language) : [])).join(' · ')}</small>
        </>
      ),
    },
    { key: 'owner', header: t('patient.owner'), render: ({ owner }) => owner && fullName(owner) },
    { key: 'phone', header: t('client.phone'), render: ({ owner }) => owner?.phone && formatPhone(owner.phone) },
    {
      key: 'lastSeenAt',
      header: t('patients.lastVisit'),
      render: ({ lastSeenAt }) => lastSeenAt && formatDate(wallClock(lastSeenAt, me.practice.timeZone)),
    },
  ]
  return (
    <>
      <PageHeader title={t('patients.title')} />
      <PageBody>
        <FilterBar label={t('patients.search')}>
          <TextField
            type="search"
            label={t('patients.search')}
            autoComplete="off"
            maxLength={PatientSearch.shape.text.maxLength ?? undefined}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </FilterBar>
        <section aria-label={title} aria-busy={patients.isFetching || undefined}>
          <h2>{title}</h2>
          {patients.isError ? <LoadProblem onRetry={() => void patients.refetch()} /> : null}
          {patients.isPending ? <Skeleton variant="block" lines={3} /> : null}
          {patients.data?.patients.length === 0 ? (
            <EmptyState icon="pets" title={text === '' ? t('empty.patients.title') : t('empty.search.title')} />
          ) : null}
          {rows.length > 0 ? (
            <Table
              caption={title}
              columns={columns}
              rows={rows}
              rowKey={({ id }) => id}
              onRowClick={({ id }) => void navigate({ to: '/patients/$patientId', params: { patientId: id } })}
            />
          ) : null}
          {patients.data?.more ? <p>{t('patients.more', { shown: formatNumber(PATIENTS_FOUND_MAX) })}</p> : null}
        </section>
      </PageBody>
    </>
  )
}
