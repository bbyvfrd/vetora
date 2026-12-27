import { describe, expect, it } from 'vitest'
import { stockNeeds } from './stock.js'

const needs = (minimum: number | null, usable: number, nearestExpiry: string | null = null, expired = 0) =>
  stockNeeds({ minimum, onHand: { usable, expired, nearestExpiry } }, '2026-12-27')

describe('What a product of the stock needs (#69)', () => {
  it('is low below its minimum, never without one, and out with nothing to use', () => {
    expect(needs(10, 9.5)).toMatchObject({ low: true, out: false })
    expect(needs(10, 10)).toMatchObject({ low: false, out: false })
    expect(needs(0, 0)).toMatchObject({ low: false, out: true })
    expect(needs(null, 0)).toMatchObject({ low: false, out: true })
    expect(needs(5, 0)).toMatchObject({ low: true, out: true })
  })

  it('is expiring from the 90th day before a last day, and expired with stock past it', () => {
    expect(needs(null, 1, '2027-03-27').expiring).toBe(true)
    expect(needs(null, 1, '2027-03-28').expiring).toBe(false)
    expect(needs(null, 1, '2026-12-27')).toMatchObject({ expiring: true, expired: false })
    expect(needs(null, 0, null, 3)).toMatchObject({ expiring: false, expired: true })
  })
})
