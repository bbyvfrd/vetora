import { useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { can } from '@vetora/contracts'
import { Button, formatDate, PageBody, PageHeader } from '@vetora/ui'
import { type CSSProperties, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { meQuery } from '../session'
import { AppointmentDrawer } from './AppointmentDrawer'
import { ExpectedCard } from './ExpectedCard'
import { LivePaused } from './live-paused'
import { useToday } from './now'
import { QueueCard } from './QueueCard'
import { VisitsTodayCard } from './VisitsTodayCard'

/** Layout glue: two cards side by side where the page is wide enough for both, one under another where it is not. */
const sideBySide: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 480px), 1fr))',
  alignItems: 'start',
  gap: 'var(--space-4)',
}

/**
 * Today, the signed in home (#22, #81; spec #79, stories 7 to 13): who is waiting, who is still expected, and the day's
 * visits, all live. Its primary action is New visit, for whoever comes without an appointment. A groomer reads none of
 * it (spec #18, story 72) and sees the empty page.
 */
export function TodayPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { data: me } = useSuspenseQuery(meQuery)
  const today = useToday(me)
  const [openedId, setOpenedId] = useState<string>()
  const keeps = can(me.practice.roles, 'keepSchedule')
  return (
    <>
      <PageHeader
        title={t('today.title')}
        subtitle={formatDate(today, { style: 'weekday' })}
        actions={
          keeps ? (
            <>
              <Button icon="event" onClick={() => void navigate({ to: '/schedule/new' })}>
                {t('schedule.newAppointment')}
              </Button>
              <Button variant="primary" icon="add" onClick={() => void navigate({ to: '/visits/new' })}>
                {t('visitsToday.newVisit')}
              </Button>
            </>
          ) : undefined
        }
      />
      <PageBody>
        {keeps ? (
          <>
            <LivePaused me={me} />
            <div style={sideBySide}>
              <QueueCard me={me} />
              <ExpectedCard me={me} onOpen={setOpenedId} />
            </div>
          </>
        ) : null}
        <VisitsTodayCard me={me} />
      </PageBody>
      {openedId ? <AppointmentDrawer me={me} appointmentId={openedId} onClose={() => setOpenedId(undefined)} /> : null}
    </>
  )
}
