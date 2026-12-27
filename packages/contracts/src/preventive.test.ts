import { describe, expect, it } from 'vitest'
import { proposedNextDate } from './preventive.js'

/** PT-3: a young animal's next one comes sooner, until the age its protocol names (spec #90, ADR 0017). */
describe('the next date a protocol proposes', () => {
  const combined = { days: 365, young: { untilWeeks: 16, days: 21 } }

  it('is an interval later, over a year end and a leap day too', () => {
    expect(proposedNextDate({ days: 365, young: null }, '2020-01-01', '2026-12-27')).toBe('2027-12-27')
    expect(proposedNextDate({ days: 365, young: null }, null, '2027-12-27')).toBe('2028-12-26')
    expect(proposedNextDate({ days: 30, young: null }, null, '2026-12-27')).toBe('2027-01-26')
  })

  it('is sooner until the day the animal is old enough', () => {
    // Sixteen weeks are 112 days: 23 April.
    expect(proposedNextDate(combined, '2027-01-01', '2027-04-22')).toBe('2027-05-13')
    expect(proposedNextDate(combined, '2027-01-01', '2027-04-23')).toBe('2028-04-22')
  })

  it('takes an animal of unknown age for a grown one', () => {
    expect(proposedNextDate(combined, null, '2026-12-27')).toBe('2027-12-27')
  })
})
