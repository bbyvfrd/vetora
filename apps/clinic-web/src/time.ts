import { TZDate, tz } from '@date-fns/tz'
import { addDays, differenceInCalendarDays, format, lastDayOfMonth, parseISO, startOfISOWeek } from 'date-fns'

/**
 * The time zone boundary (docs/design.md, "Formatters": Time; docs/domain.md §10): the API sends instants in UTC and the
 * design system's formatters read a `Date` through its local getters, so an instant is turned into the practice's wall
 * clock here, never with `new Date(instant)` straight from the API. The zone is the practice's, from `/api/me`.
 */

/** A UTC instant as the practice's wall clock, for `formatTime` and `formatDate`. */
export const wallClock = (instant: string, timeZone: string): Date => new TZDate(instant, timeZone)

/** The practice's today, `YYYY-MM-DD`, for `formatAge` and `formatDate`'s `relativeTo`. */
export const practiceToday = (timeZone: string): string => format(new Date(), 'yyyy-MM-dd', { in: tz(timeZone) })

/** The day so many days after a day, or before it, both `YYYY-MM-DD`. */
export const daysAfter = (day: string, days: number): string => format(addDays(parseISO(day), days), 'yyyy-MM-dd')

/** How many days from one day to another, both `YYYY-MM-DD`; below zero when the second is before the first. */
export const daysFrom = (from: string, to: string): number => differenceInCalendarDays(parseISO(to), parseISO(from))

/** The day after a day, both `YYYY-MM-DD`. */
export const dayAfter = (day: string): string => daysAfter(day, 1)

/** The seven days, from Monday, of the week a day is in. */
export const weekOf = (day: string): string[] => {
  const monday = format(startOfISOWeek(parseISO(day)), 'yyyy-MM-dd')
  return Array.from({ length: 7 }, (_, index) => daysAfter(monday, index))
}

/** The first and the last day, both `YYYY-MM-DD`, of the month a day is in. */
export const monthOf = (day: string): { from: string; to: string } => ({
  from: `${day.slice(0, 8)}01`,
  to: format(lastDayOfMonth(parseISO(day)), 'yyyy-MM-dd'),
})

/** The day an instant falls on where the practice is, `YYYY-MM-DD`. */
export const dayOf = (instant: string, timeZone: string): string => format(wallClock(instant, timeZone), 'yyyy-MM-dd')
