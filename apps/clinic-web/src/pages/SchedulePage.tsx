import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { getRouteApi, useNavigate } from '@tanstack/react-router'
import { type AppointmentSummary, can, type Me, type ScheduleSetup } from '@vetora/contracts'
import {
  Button,
  DatePicker,
  EmptyState,
  FilterBar,
  formatCount,
  formatDate,
  formatTime,
  PageBody,
  PageHeader,
  RadioGroup,
  Schedule,
  type ScheduleColumn,
  type ScheduleEvent,
  ScheduleKey,
  Select,
  Skeleton,
} from '@vetora/ui'
import type { TFunction } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { appointmentsQuery, scheduleSetupQuery } from '../api/schedule'
import { nameIn } from '../names'
import { meQuery } from '../session'
import { dayOf, daysAfter, practiceToday, wallClock, weekOf } from '../time'
import { AppointmentDrawer } from './AppointmentDrawer'
import { drawnStatus } from './appointment-status'
import { calendarLabels } from './date-field'
import { LivePaused } from './live-paused'
import { LoadProblem } from './load-problem'
import { useNow } from './now'

const route = getRouteApi('/_app/schedule/')

/** The hours always shown; a day with something outside them is shown whole. */
const OPEN = '08:00'
const CLOSE = '20:00'

/**
 * The Schedule (#80; spec #79, story 4): a day with a column for each vet, or a week of one of them. An appointment
 * opens beside it, and free time from today on starts a new one there. What it shows is in the address, so the way back
 * from a booking returns to the same day.
 */
export function SchedulePage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { data: me } = useSuspenseQuery(meQuery)
  const { timeZone } = me.practice
  const today = practiceToday(timeZone)
  const now = useNow()
  const { day = today, view = 'day', vet: named } = route.useSearch()
  const setup = useQuery(scheduleSetupQuery(me))
  const vets = setup.data?.veterinarians ?? []
  const vet = [named, me.id].find((id) => vets.some((known) => known.id === id)) ?? vets[0]?.id
  const days = view === 'week' ? weekOf(day) : [day]
  const from = days[0] as string
  const to = days[days.length - 1] as string
  const read = useQuery(appointmentsQuery(me, from, to))
  const [openedId, setOpenedId] = useState<string>()

  const show = (search: { day?: string; view?: 'week' | 'day'; vet?: string }) => {
    const next = { day, view, vet: named, ...search }
    void navigate({
      to: '/schedule',
      search: { day: next.day, view: next.view === 'week' ? 'week' : undefined, vet: next.vet },
    })
  }
  const step = view === 'week' ? 7 : 1
  const toNew = (search: { day?: string; time?: string; vet?: string }) =>
    void navigate({ to: '/schedule/new', search })

  const shown = read.data?.filter((item) => view === 'day' || item.veterinarian.id === vet) ?? []
  const events = shown.map((item) => eventOf(t, i18n.language, timeZone, item, view))
  const columns = view === 'week' ? weekColumns(days, today) : dayColumns(t, vets, shown, events)
  const title = view === 'week' ? `${formatDate(from)} – ${formatDate(to)}` : formatDate(day, { style: 'weekday' })
  const loading = setup.isPending || read.isPending

  return (
    <>
      <PageHeader
        title={t('schedule.title')}
        subtitle={read.data ? `${title} · ${countOf(t, shown.length)}` : title}
        actions={
          <>
            {can(me.practice.roles, 'setUpSchedule') ? (
              <Button icon="settings" onClick={() => void navigate({ to: '/schedule/setup' })}>
                {t('schedule.setUp')}
              </Button>
            ) : null}
            <Button
              variant="primary"
              icon="add"
              onClick={() => toNew({ day: day < today ? undefined : day, vet: view === 'week' ? vet : undefined })}
            >
              {t('schedule.newAppointment')}
            </Button>
          </>
        }
      />
      <PageBody fill>
        <LivePaused me={me} />
        <FilterBar label={t('schedule.filters')}>
          <Button iconOnly icon="chevron_left" onClick={() => show({ day: daysAfter(day, -step) })}>
            {t(view === 'week' ? 'schedule.previousWeek' : 'schedule.previousDay')}
          </Button>
          <Button onClick={() => show({ day: undefined })}>{t('schedule.today')}</Button>
          <Button iconOnly icon="chevron_right" onClick={() => show({ day: daysAfter(day, step) })}>
            {t(view === 'week' ? 'schedule.nextWeek' : 'schedule.nextDay')}
          </Button>
          <DatePicker
            label={t('schedule.day')}
            hideLabel
            value={day}
            onChange={(chosen) => {
              if (chosen !== '') show({ day: chosen })
            }}
            labels={calendarLabels(t)}
            invalidMessage={t('field.date', { example: t('field.dateExample') })}
          />
          <RadioGroup
            label={t('schedule.view')}
            hideLabel
            orientation="horizontal"
            value={view}
            onChange={(chosen) => show({ view: chosen === 'week' ? 'week' : 'day' })}
            options={[
              { value: 'day', label: t('schedule.day') },
              { value: 'week', label: t('schedule.week') },
            ]}
          />
          {view === 'week' && vet ? (
            <Select
              label={t('appointment.vet')}
              hideLabel
              value={vet}
              onChange={(event) => show({ vet: event.target.value })}
              options={vets.map(({ id, displayName }) => ({ value: id, label: displayName }))}
            />
          ) : null}
        </FilterBar>
        {setup.isError || read.isError ? (
          <LoadProblem
            onRetry={() => {
              void setup.refetch()
              void read.refetch()
            }}
          />
        ) : null}
        {loading && !setup.isError && !read.isError ? (
          <section aria-label={t('schedule.title')} aria-busy="true">
            <Skeleton variant="block" lines={8} />
          </section>
        ) : null}
        {setup.data && read.data && columns.length === 0 ? (
          <EmptyState icon="calendar_month" title={t('schedule.noVets')} />
        ) : null}
        {setup.data ? <ScheduleKey label={t('schedule.types')} items={keyItems(setup.data, i18n.language)} /> : null}
        {setup.data && read.data && columns.length > 0 ? (
          <Schedule
            label={`${t('schedule.title')}, ${title}`}
            columns={columns}
            events={events}
            {...hoursOf(events)}
            slotMinutes={slotOf(setup.data)}
            now={days.includes(today) ? formatTime(wallClock(now.toISOString(), timeZone)) : undefined}
            selectedId={openedId}
            onEventClick={({ id }) => setOpenedId(id)}
            compact={view === 'week'}
            // What is over is not booked.
            onSlotClick={
              to < today
                ? undefined
                : (columnId, time) => {
                    const pressed = view === 'week' ? { day: columnId, vet } : { day, vet: columnId }
                    if (pressed.day >= today) toNew({ ...pressed, time })
                  }
            }
          />
        ) : null}
      </PageBody>
      {openedId ? <AppointmentDrawer me={me} appointmentId={openedId} onClose={() => setOpenedId(undefined)} /> : null}
    </>
  )
}

/** An appointment as the grid draws it, in the column of its vet or of its day. */
function eventOf(
  t: TFunction,
  language: string,
  timeZone: Me['practice']['timeZone'],
  { id, startsAt, endsAt, patient, reason, type, status, veterinarian }: AppointmentSummary,
  view: 'day' | 'week',
): ScheduleEvent {
  const day = dayOf(startsAt, timeZone)
  return {
    id,
    columnId: view === 'week' ? day : veterinarian.id,
    start: formatTime(wallClock(startsAt, timeZone)),
    // The grid ends with the day.
    end: dayOf(endsAt, timeZone) === day ? formatTime(wallClock(endsAt, timeZone)) : '24:00',
    title: patient.name,
    detail: [nameIn(type.name, language), reason].filter(Boolean).join(' · '),
    category: type.category ?? undefined,
    status: drawnStatus[status],
    statusLabel: t(`appointment.status.${status}`),
  }
}

/** Each vet, and whoever else has an appointment that day: one who has left since is still booked. */
function dayColumns(
  t: TFunction,
  vets: ScheduleSetup['veterinarians'],
  shown: AppointmentSummary[],
  events: ScheduleEvent[],
): ScheduleColumn[] {
  const columns = new Map(vets.map((vet) => [vet.id, vet.displayName]))
  for (const { veterinarian } of shown) columns.set(veterinarian.id, veterinarian.displayName)
  return [...columns].map(([id, title]) => ({ id, title, subtitle: countIn(t, events, id) }))
}

const weekColumns = (days: string[], today: string): ScheduleColumn[] =>
  days.map((day) => ({
    id: day,
    title: formatDate(day, { style: 'weekdayAlone' }),
    subtitle: formatDate(day, { style: 'day' }),
    current: day === today,
  }))

/** How many appointments there are, in words. */
const countOf = (t: TFunction, count: number) => formatCount(count, t('count.appointment', { returnObjects: true }))

/** The same of one column; nothing for none. */
const countIn = (t: TFunction, events: ScheduleEvent[], columnId: string): string | undefined => {
  const count = events.filter((event) => event.columnId === columnId).length
  return count > 0 ? countOf(t, count) : undefined
}

/** The hours the grid covers: 8:00 to 20:00, longer when something is booked outside them. */
const hoursOf = (events: ScheduleEvent[]) => ({
  from: [OPEN, ...events.map(({ start }) => start)].sort()[0],
  to: [CLOSE, ...events.map(({ end }) => end)].sort().at(-1),
})

/** The rows of the grid: half hours, or quarters once anything offered does not fill them. */
const slotOf = ({ types }: ScheduleSetup): 15 | 30 =>
  types.every((type) => !type.active || type.durationMinutes % 30 === 0) ? 30 : 15

/** The colours, each with the types that wear it. */
function keyItems({ types }: ScheduleSetup, language: string) {
  const labels = new Map<ScheduleSetup['types'][number]['category'], string[]>()
  for (const { active, category, name } of types) {
    if (active) labels.set(category, [...(labels.get(category) ?? []), nameIn(name, language)])
  }
  return [...labels].map(([category, names]) => ({ category: category ?? undefined, label: names.join(', ') }))
}
