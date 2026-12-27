import { z } from 'zod'
import { DAY_MS } from './days.js'

/**
 * What every practice route shares (spec 0001, "Tenancy and data topology": Request context; spec #18): the practice in
 * the path, `/api/p/{practiceId}/…`, and the location the request acts at in a header, which the API checks against
 * the practice's active locations before any handler runs. The web app takes both from `GET /api/me`.
 */

/** The header naming the location a practice request acts at: one of the practice's active locations. */
export const LOCATION_HEADER = 'vetora-location'

/** The path parameter of every practice route. */
export const PracticePath = z.object({
  /** The practice's id, from `GET /api/me`. */
  practiceId: z.uuid(),
})
export type PracticePath = z.infer<typeof PracticePath>

/** A version as the entity tag `If-Match` carries: the number in quotes, `"3"` (a visit's #22, an invoice's #25, a prescription's #43). */
export const VersionTag = z.string().regex(/^"[1-9]\d*"$/, 'The version in quotes, such as "3"')

/** The `If-Match` value for a version. */
export const versionTag = (version: number): string => `"${version}"`

/** The version an `If-Match` value carries (validated by VersionTag). */
export const versionOfTag = (tag: string): number => Number(tag.slice(1, -1))

/** The headers every practice route requires. */
export const PracticeHeaders = z.object({
  /** One of the practice's active locations, from `GET /api/me`; the default one unless the person chose another. */
  [LOCATION_HEADER]: z.uuid(),
})
export type PracticeHeaders = z.infer<typeof PracticeHeaders>

/** The headers of a change to a versioned record: the practice's, and the version the change was made against. */
export const ChangeHeaders = PracticeHeaders.extend({
  /** The record's version as the person last read it, `"3"`: a change made against an older one answers 412. */
  'if-match': VersionTag,
})
export type ChangeHeaders = z.infer<typeof ChangeHeaders>

/** A day sent to the API, `YYYY-MM-DD`: ISO 8601 counts a year 0000, which Postgres has no date for. */
export const CalendarDay = z.iso.date().refine((day) => day >= '0001-01-01', { message: 'A day from the year 1 on' })
export type CalendarDay = z.infer<typeof CalendarDay>

/** The longest period read at once: a year and its leap day. */
export const PERIOD_DAYS_MAX = 366

/** Whether `from` to `to`, two `YYYY-MM-DD` days, can be read at once: in order, and not above the longest period. */
export function isPeriod({ from, to }: { from: string; to: string }): boolean {
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1
  return days >= 1 && days <= PERIOD_DAYS_MAX
}

/** A period of days, both ends in it, in the practice's time zone. */
export const Period = z
  .object({
    /** The first day, `YYYY-MM-DD`. */
    from: CalendarDay,
    /** The last day, `YYYY-MM-DD`. */
    to: CalendarDay,
  })
  .refine(isPeriod, { message: `from 1 to ${PERIOD_DAYS_MAX} days, the last not before the first` })
export type Period = z.infer<typeof Period>
