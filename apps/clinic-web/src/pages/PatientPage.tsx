import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { can, type Me, type PatientRecord, type PatientVersion } from '@vetora/contracts'
import {
  Button,
  Card,
  DetailList,
  EmptyState,
  formatDate,
  formatNumber,
  formatPhone,
  formatTime,
  LineChart,
  Menu,
  type MenuItem,
  PageBody,
  PageHeader,
  PatientHeader,
  Skeleton,
  Table,
  type TableColumn,
  Tabs,
  Timeline,
  toast,
} from '@vetora/ui'
import { type MouseEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { patientQuery, refreshPatients } from '../api/patients'
import { fullName, nameIn } from '../names'
import { meQuery } from '../session'
import { practiceToday, wallClock } from '../time'
import { weightIn } from '../units'
import { AlertsCard } from './AlertsCard'
import { AppointmentDrawer } from './AppointmentDrawer'
import { balanceText } from './balance'
import { ChangeProblem, useChanges } from './changes'
import { changeLife, DeathDialog } from './DeathDialog'
import { ConsentFormButton, DocumentsCard } from './DocumentsCard'
import { EditPatientDrawer } from './EditPatientDrawer'
import { FilesCard } from './FilesCard'
import { LoadProblem } from './load-problem'
import { NewOwnerDrawer } from './NewOwnerDrawer'
import { ProblemsCard } from './ProblemsCard'
import { alertBadges, patientFacts } from './patient-facts'
import { stacked } from './stacked'
import { VaccinationsCard } from './VaccinationsCard'

/** How many of the visits the overview shows. */
const RECENT_VISITS = 5

const TABS = ['overview', 'visits', 'vaccinations', 'files'] as const
type Tab = (typeof TABS)[number]

/**
 * A patient's page (#84, #85; spec #83, stories 2 to 8): who they are, with the alerts beside the name; what is wrong
 * with them, how their weight moved, their visits and what is booked; whose they are and were (PT-1). The details, the
 * owner and a death are kept here, and the vaccinations (#91) and the files attached to them (#87) have a tab each. A dead patient's page says so and still shows everything (PT-4).
 */
export function PatientPage({ patientId }: { patientId: string }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { data: me } = useSuspenseQuery(meQuery)
  const patient = useQuery(patientQuery(me, patientId))
  const back = {
    label: t('patients.title'),
    href: '/patients',
    onClick: (event: MouseEvent) => {
      event.preventDefault()
      void navigate({ to: '/patients' })
    },
  }
  if (patient.data) return <Opened me={me} patient={patient.data} back={back} />
  return (
    <>
      <PageHeader title={t('patient.title')} back={back} />
      <PageBody>
        {patient.isError ? <LoadProblem onRetry={() => void patient.refetch()} /> : null}
        {patient.isPending ? <Skeleton variant="block" lines={6} /> : null}
      </PageBody>
    </>
  )
}

type OpenedProps = {
  me: Me
  patient: PatientRecord
  back: { label: string; href: string; onClick: (event: MouseEvent) => void }
}

function Opened({ me, patient, back }: OpenedProps) {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [tab, setTab] = useState<Tab>('overview')
  const [open, setOpen] = useState<'details' | 'owner' | 'death'>()
  const changes = useChanges<PatientVersion>(() => void refreshPatients(queryClient, me))
  const { id, owner, deceasedOn } = patient
  const weight = patient.weights.at(-1)

  const revive = async () => {
    if (await changes.send(() => changeLife(me, patient, null))) {
      toast({ title: t('toast.patient.alive'), status: 'success' })
    }
  }
  const items: MenuItem[] = [
    { id: 'details', label: t('patient.edit'), icon: 'edit' },
    { id: 'owner', label: t('patient.newOwner'), icon: 'person' },
    patient.lifeStatus === 'deceased'
      ? { id: 'alive', label: t('patient.aliveAgain'), separatorBefore: true }
      : { id: 'death', label: t('patient.recordDeath'), separatorBefore: true },
  ]
  const panel = `patient-panel-${tab}`
  const failed = (
    <ChangeProblem
      problem={changes.problem}
      onReload={() => {
        changes.clearProblem()
        void refreshPatients(queryClient, me)
      }}
    />
  )

  return (
    <>
      <PatientHeader
        name={patient.name}
        facts={[
          ...patientFacts(t, i18n.language, patient, deceasedOn ?? practiceToday(me.practice.timeZone)),
          ...(weight ? [{ label: t('visit.vital.weight'), value: weightIn(t, weight.kg) }] : []),
          ...(patient.microchipNumber ? [{ label: t('patient.microchipNumber'), value: patient.microchipNumber }] : []),
        ]}
        alerts={alertBadges(t, patient.alerts)}
        inactiveLabel={patient.lifeStatus === 'deceased' ? t('patient.deceased') : undefined}
        back={back}
        actions={
          can(me.practice.roles, 'registerClientsAndPatients') ? (
            <>
              <Menu
                align="end"
                trigger={
                  <Button variant="ghost" icon="more_vert" iconOnly>
                    {t('patient.more')}
                  </Button>
                }
                items={items}
                onSelect={(item) => {
                  if (item === 'alive') void revive()
                  else setOpen(item as typeof open)
                }}
              />
              {/* Nobody books or sees the dead (PT-4), and a visit has a client to pay for it. */}
              {patient.lifeStatus === 'alive' && owner ? (
                <>
                  <Button
                    icon="stethoscope"
                    onClick={() => void navigate({ to: '/visits/new', search: { patient: id } })}
                  >
                    {t('visitsToday.newVisit')}
                  </Button>
                  <Button
                    variant="primary"
                    icon="add"
                    onClick={() => void navigate({ to: '/schedule/new', search: { patient: id } })}
                  >
                    {t('schedule.newAppointment')}
                  </Button>
                </>
              ) : null}
            </>
          ) : undefined
        }
      >
        <Tabs
          label={t('patient.sections')}
          idPrefix="patient"
          items={TABS.map((value) => ({ id: value, label: t(`patient.${value}`) }))}
          value={tab}
          onChange={(value) => setTab(value as Tab)}
        />
      </PatientHeader>
      <div role="tabpanel" id={panel} aria-labelledby={`patient-tab-${tab}`}>
        {tab === 'overview' ? (
          <PageBody aside={<Aside me={me} patient={patient} />}>
            {failed}
            <ProblemsCard me={me} patientId={id} visitId={null} />
            <RecentVisits me={me} patient={patient} onAll={() => setTab('visits')} />
            <Weights me={me} weights={patient.weights} />
          </PageBody>
        ) : (
          <PageBody>
            {failed}
            {tab === 'visits' ? <Visits me={me} patient={patient} /> : null}
            {tab === 'vaccinations' ? <VaccinationsCard me={me} patient={patient} /> : null}
            {tab === 'files' ? (
              <>
                <DocumentsCard
                  me={me}
                  of={{ patientId: id }}
                  actions={
                    patient.lifeStatus === 'alive' ? (
                      <ConsentFormButton me={me} patientId={id} visitId={null} />
                    ) : undefined
                  }
                />
                <FilesCard me={me} patientId={id} />
              </>
            ) : null}
          </PageBody>
        )}
      </div>
      {open === 'details' ? <EditPatientDrawer me={me} patient={patient} onClose={() => setOpen(undefined)} /> : null}
      {open === 'owner' ? <NewOwnerDrawer me={me} patient={patient} onClose={() => setOpen(undefined)} /> : null}
      {open === 'death' ? <DeathDialog me={me} patient={patient} onClose={() => setOpen(undefined)} /> : null}
    </>
  )
}

type PartProps = { me: Me; patient: PatientRecord }

function RecentVisits({ me, patient, onAll }: PartProps & { onAll: () => void }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { visits } = patient
  return (
    <Card
      title={t('patient.recentVisits')}
      footer={
        visits.length > RECENT_VISITS ? (
          <Button variant="ghost" size="sm" onClick={onAll}>
            {t('patient.allVisits')}
          </Button>
        ) : undefined
      }
    >
      {visits.length === 0 ? (
        <EmptyState size="sm" icon="stethoscope" title={t('empty.patientVisits.title')} />
      ) : (
        <Timeline
          label={t('patient.recentVisits')}
          items={visits.slice(0, RECENT_VISITS).map((visit) => {
            const date = formatDate(wallClock(visit.startedAt, me.practice.timeZone))
            return {
              id: visit.id,
              title: visit.reasonForVisit || t('visit.notRecorded'),
              date,
              detail: [visit.diagnosis, visit.veterinarian.displayName].filter(Boolean).join(' · '),
              ...(visit.status === 'draft' ? { status: 'info', statusLabel: t('visit.status.draft') } : {}),
              action: (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`${t('appointment.openVisit')}: ${date}`}
                  onClick={() => void navigate({ to: '/visits/$visitId', params: { visitId: visit.id } })}
                >
                  {t('appointment.openVisit')}
                </Button>
              ),
            }
          })}
        />
      )}
    </Card>
  )
}

/** Every weight taken, the oldest first (PT-2). */
function Weights({ me, weights }: { me: Me; weights: PatientRecord['weights'] }) {
  const { t } = useTranslation()
  return (
    <Card title={t('patient.weights')}>
      {weights.length === 0 ? (
        <EmptyState size="sm" icon="monitor_weight" title={t('empty.weights.title')} />
      ) : (
        <LineChart
          caption={t('patient.weights')}
          categories={weights.map(({ occurredAt }) => formatDate(wallClock(occurredAt, me.practice.timeZone)))}
          series={[{ id: 'weight', label: t('visit.vital.weight'), values: weights.map(({ kg }) => kg) }]}
          format={(kg) => formatNumber(kg, { decimals: 1 })}
          height={200}
          labels={{ chart: t('chart.chart'), table: t('chart.table'), category: t('clientAccount.date') }}
        />
      )}
    </Card>
  )
}

type VisitRow = PatientRecord['visits'][number]

function Visits({ me, patient }: PartProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const columns: TableColumn<VisitRow>[] = [
    {
      key: 'startedAt',
      header: t('clientAccount.date'),
      render: ({ startedAt }) => formatDate(wallClock(startedAt, me.practice.timeZone)),
    },
    { key: 'reason', header: t('visit.section.reasonForVisit'), render: ({ reasonForVisit }) => reasonForVisit },
    { key: 'diagnosis', header: t('visit.section.diagnosis'), render: ({ diagnosis }) => diagnosis },
    { key: 'vet', header: t('visitsToday.vet'), render: ({ veterinarian }) => veterinarian.displayName },
    { key: 'status', header: t('visitsToday.status'), render: ({ status }) => t(`visit.status.${status}`) },
  ]
  return (
    <Table
      caption={t('patient.visits')}
      columns={columns}
      rows={patient.visits}
      rowKey={({ id }) => id}
      emptyText={t('empty.patientVisits.title')}
      onRowClick={({ id }) => void navigate({ to: '/visits/$visitId', params: { visitId: id } })}
    />
  )
}

/** Beside the history: what is booked, what to watch out for, whose they are and were, and the details. */
function Aside({ me, patient }: PartProps) {
  const { t, i18n } = useTranslation()
  const [opened, setOpened] = useState<string>()
  const clock = (instant: string) => wallClock(instant, me.practice.timeZone)
  const { owner, appointments, earlierOwners, birthDate, birthDateIsEstimate, deceasedOn } = patient
  const balance = owner ? balanceText(t, owner.balance) : undefined
  const born = birthDate ? formatDate(birthDate) : undefined
  return (
    <>
      <Card title={t('patient.booked')}>
        {appointments.length === 0 ? (
          <EmptyState size="sm" icon="event" title={t('empty.booked.title')} />
        ) : (
          <Timeline
            label={t('patient.booked')}
            items={appointments.map((appointment) => {
              const date = `${formatDate(clock(appointment.startsAt))}, ${formatTime(clock(appointment.startsAt))}`
              return {
                id: appointment.id,
                title: nameIn(appointment.type, i18n.language),
                date,
                detail: appointment.veterinarian.displayName,
                upcoming: true,
                action: (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="chevron_right"
                    iconOnly
                    aria-label={`${t('appointment.title')}: ${date}`}
                    onClick={() => setOpened(appointment.id)}
                  >
                    {t('appointment.title')}
                  </Button>
                ),
              }
            })}
          />
        )}
      </Card>
      <AlertsCard me={me} patient={patient} />
      <Card title={t('patient.owner')}>
        <div style={stacked}>
          <DetailList
            items={[
              {
                label: t('client.title'),
                value: owner ? (
                  <Link className="vt-link" to="/clients/$clientId" params={{ clientId: owner.id }}>
                    {fullName(owner)}
                  </Link>
                ) : null,
              },
              {
                label: t('client.phone'),
                value: owner?.phone ? (
                  <a className="vt-link" href={`tel:${owner.phone.replace(/[^\d+]/g, '')}`}>
                    {formatPhone(owner.phone)}
                  </a>
                ) : null,
              },
              { label: t('patient.ownerSince'), value: owner ? formatDate(owner.from) : null },
            ]}
          />
          {balance ? <p>{balance}</p> : null}
          {earlierOwners.length > 0 ? (
            <div>
              <h3>{t('patient.earlierOwners')}</h3>
              {earlierOwners.map((earlier) => (
                <p key={`${earlier.id}:${earlier.from}`}>
                  {fullName(earlier)}
                  <br />
                  <small>{t('patient.period', { from: formatDate(earlier.from), to: formatDate(earlier.to) })}</small>
                </p>
              ))}
            </div>
          ) : null}
        </div>
      </Card>
      <Card title={t('patient.details')}>
        <DetailList
          items={[
            ...(deceasedOn ? [{ label: t('patient.deceasedOn'), value: formatDate(deceasedOn) }] : []),
            {
              label: t('patient.birthDate'),
              value: born && birthDateIsEstimate ? t('patient.about', { date: born }) : born,
            },
            { label: t('patient.colour'), value: patient.colour },
            { label: t('patient.microchipNumber'), value: patient.microchipNumber },
            { label: t('patient.passportNumber'), value: patient.passportNumber },
            { label: t('patient.notes'), value: patient.notes },
          ]}
        />
      </Card>
      {opened ? <AppointmentDrawer me={me} appointmentId={opened} onClose={() => setOpened(undefined)} /> : null}
    </>
  )
}
