import { describe, expect, it } from 'vitest'
import { CalendarDay } from './practice.js'

describe('CalendarDay (#64)', () => {
  it('is a real day from the year 1 on', () => {
    for (const day of ['0001-01-01', '2026-12-27', '2028-02-29'])
      expect(CalendarDay.safeParse(day).success, day).toBe(true)
    for (const day of ['0000-01-01', '2026-02-29', '27.12.2026', ''])
      expect(CalendarDay.safeParse(day).success, day).toBe(false)
  })
})
