import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { ScheduleSetup } from '@vetora/contracts'
import { Button, Card, formatDuration, PageBody, PageHeader, Skeleton, Table, type TableColumn } from '@vetora/ui'
import { type MouseEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { scheduleSetupQuery } from '../api/schedule'
import { nameIn } from '../names'
import { meQuery } from '../session'
import { AppointmentTypeDialog } from './AppointmentTypeDialog'
import { LoadProblem } from './load-problem'
import { RoomDialog } from './RoomDialog'

type Room = ScheduleSetup['rooms'][number]
type AppointmentType = ScheduleSetup['types'][number]

/**
 * What appointments are booked with (#80; spec #79, story 6), for the manager: the rooms of this branch, and how long
 * each type lasts, whether it takes a room (RS-2) and whether it is still offered.
 */
export function ScheduleSetupPage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { data: me } = useSuspenseQuery(meQuery)
  const setup = useQuery(scheduleSetupQuery(me))
  const [room, setRoom] = useState<Room | 'new'>()
  const [type, setType] = useState<AppointmentType>()
  const yesNo = (value: boolean) => t(value ? 'answer.yes' : 'answer.no')

  const roomColumns: TableColumn<Room>[] = [
    { key: 'name', header: t('schedule.roomName') },
    { key: 'active', header: t('schedule.offered'), render: ({ active }) => yesNo(active) },
    {
      key: 'actions',
      header: t('stock.actions'),
      render: (row) => (
        <Button size="sm" icon="edit" aria-label={`${t('action.edit')}: ${row.name}`} onClick={() => setRoom(row)}>
          {t('action.edit')}
        </Button>
      ),
    },
  ]
  const typeColumns: TableColumn<AppointmentType>[] = [
    { key: 'name', header: t('appointment.type'), render: ({ name }) => nameIn(name, i18n.language) },
    {
      key: 'durationMinutes',
      header: t('schedule.duration'),
      numeric: true,
      render: ({ durationMinutes }) => formatDuration(durationMinutes),
    },
    { key: 'needsRoom', header: t('schedule.needsRoom'), render: ({ needsRoom }) => yesNo(needsRoom) },
    { key: 'active', header: t('schedule.offered'), render: ({ active }) => yesNo(active) },
    {
      key: 'actions',
      header: t('stock.actions'),
      render: (row) => (
        <Button
          size="sm"
          icon="edit"
          aria-label={`${t('action.edit')}: ${nameIn(row.name, i18n.language)}`}
          onClick={() => setType(row)}
        >
          {t('action.edit')}
        </Button>
      ),
    },
  ]
  return (
    <>
      <PageHeader
        title={t('schedule.setUp')}
        back={{
          label: t('schedule.title'),
          href: '/schedule',
          onClick: (event: MouseEvent) => {
            event.preventDefault()
            void navigate({ to: '/schedule' })
          },
        }}
        actions={
          <Button variant="primary" icon="add" onClick={() => setRoom('new')}>
            {t('schedule.addRoom')}
          </Button>
        }
      />
      <PageBody>
        {setup.isError ? <LoadProblem onRetry={() => void setup.refetch()} /> : null}
        <Card title={t('schedule.rooms')} padding="none">
          <div aria-busy={setup.isPending || undefined}>
            {setup.isPending ? <Skeleton variant="block" lines={2} /> : null}
            {setup.data ? (
              <Table
                caption={t('schedule.rooms')}
                columns={roomColumns}
                rows={setup.data.rooms}
                rowKey={({ id }) => id}
              />
            ) : null}
          </div>
        </Card>
        <Card title={t('schedule.types')} padding="none">
          <div aria-busy={setup.isPending || undefined}>
            {setup.isPending ? <Skeleton variant="block" lines={6} /> : null}
            {setup.data ? (
              <Table
                caption={t('schedule.types')}
                columns={typeColumns}
                rows={setup.data.types}
                rowKey={({ id }) => id}
              />
            ) : null}
          </div>
        </Card>
      </PageBody>
      {room ? <RoomDialog me={me} room={room === 'new' ? null : room} onClose={() => setRoom(undefined)} /> : null}
      {type ? <AppointmentTypeDialog me={me} type={type} onClose={() => setType(undefined)} /> : null}
    </>
  )
}
