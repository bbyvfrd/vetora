import type { DueItem, Me } from '@vetora/contracts'
import { formatCount, formatDate, formatTime, type TimelineItem } from '@vetora/ui'
import type { TFunction } from 'i18next'
import { nameIn } from '../names'
import { daysFrom, practiceToday, wallClock } from '../time'

/** How something due reads wherever it is shown (#91, #93): on the due list, a patient's page and the visit's. */

/** How far ahead the due list looks; something due by then is said to be due soon. */
export const SOON_DAYS = 30

/** How near a due day is, as a badge says it; nothing while it is far. */
export function dueStatus(t: TFunction, dueOn: string, today: string): Pick<TimelineItem, 'status' | 'statusLabel'> {
  const left = daysFrom(today, dueOn)
  const days = formatCount(Math.abs(left), t('count.day', { returnObjects: true }))
  if (left < 0) return { status: 'danger', statusLabel: t('preventive.overdue', { days }) }
  if (left === 0) return { status: 'warning', statusLabel: t('preventive.dueToday') }
  return left <= SOON_DAYS ? { status: 'warning', statusLabel: t('preventive.dueIn', { days }) } : {}
}

/** What the animal is due for: a protocol's vaccination or treatment, or a recheck. */
export const dueName = (t: TFunction, { protocol }: Pick<DueItem, 'protocol'>, language: string) =>
  protocol ? nameIn(protocol.name, language) : t('recheck.title')

/** When it is booked for, on the practice's clock. */
export function bookedFor(me: Me, { startsAt }: NonNullable<DueItem['appointment']>) {
  const at = wallClock(startsAt, me.practice.timeZone)
  return `${formatDate(at)}, ${formatTime(at)}`
}

/** Something due as a line of what is ahead for the animal: one booked says so in place of how near the day is. */
export function dueLine(t: TFunction, me: Me, item: DueItem, language: string): TimelineItem {
  const { appointment, handled, recheck, dueOn } = item
  return {
    id: item.id,
    title: dueName(t, item, language),
    date: formatDate(dueOn),
    detail: [
      recheck?.reason,
      appointment ? bookedFor(me, appointment) : item.status === 'contacted' && t('due.status.contacted'),
      item.status === 'contacted' && handled?.note,
    ]
      .filter(Boolean)
      .join(' · '),
    upcoming: true,
    ...(appointment
      ? { status: 'info', statusLabel: t('due.status.booked') }
      : dueStatus(t, dueOn, practiceToday(me.practice.timeZone))),
  }
}
