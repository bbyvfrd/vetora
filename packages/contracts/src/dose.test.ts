import { describe, expect, it } from 'vitest'
import { calculateDose, doseRefusal, isAboveMax, isAmountAboveMax, isOldWeight, usualDoseFor } from './dose.js'

/** The dose calculator (#44; spec #41, "The dose calculator"; RX-5): the one place a dose is worked out. */

const meloxicam = {
  weightKg: 4.2,
  dosePerKg: 0.05,
  doseUnit: 'mg',
  concentration: 0.5,
  concentrationUnit: 'mg',
  stockUnit: 'ml',
} as const

describe('calculateDose', () => {
  it.each([
    ['4.2 kg at 0.05 mg per kg, 0.5 mg in a ml', {}, 0.42, 0.42],
    ['mcg against mg', { dosePerKg: 50, doseUnit: 'mcg' }, 0.42, 0.42],
    ['g against mg', { concentration: 0.0005, concentrationUnit: 'g' }, 0.42, 0.42],
    ['mg against mcg', { concentration: 500, concentrationUnit: 'mcg' }, 0.42, 0.42],
    ['tablets, to a quarter', { weightKg: 32, dosePerKg: 12.5, concentration: 250, stockUnit: 'tablet' }, 1.6, 1.5],
    ['up to the nearer quarter', { weightKg: 7, dosePerKg: 2, concentration: 8, stockUnit: 'tablet' }, 1.75, 1.75],
    [
      'units against units',
      { weightKg: 10, dosePerKg: 100, doseUnit: 'iu', concentration: 1000, concentrationUnit: 'iu' },
      1,
      1,
    ],
    ['to 0.01 of an ampoule', { weightKg: 3, dosePerKg: 1, concentration: 9, stockUnit: 'ampoule' }, 1 / 3, 0.33],
  ] as const)('%s', (_, change, amount, offered) => {
    const dose = calculateDose({ ...meloxicam, ...change })
    expect(dose?.amount).toBeCloseTo(amount, 9)
    expect(dose?.offered).toBe(offered)
  })

  it('keeps the result unrounded, past the noise binary fractions leave', () => {
    expect(calculateDose({ ...meloxicam, weightKg: 3.9 })).toEqual({ amount: 0.39, offered: 0.39 })
    expect(calculateDose({ ...meloxicam, weightKg: 4.257 })).toEqual({ amount: 0.4257, offered: 0.43 })
  })

  it('offers nothing when the result is less than half the smallest step: a rounded up dose would be too much', () => {
    expect(calculateDose({ ...meloxicam, weightKg: 0.1, concentration: 5, stockUnit: 'tablet' })).toEqual({
      amount: 0.001,
      offered: null,
    })
  })

  it('international units convert to nothing else', () => {
    expect(calculateDose({ ...meloxicam, doseUnit: 'iu' })).toBeUndefined()
    expect(calculateDose({ ...meloxicam, concentrationUnit: 'iu' })).toBeUndefined()
  })
})

describe('doseRefusal', () => {
  const concentration = { amount: 0.5, unit: 'mg' } as const
  it.each([
    [
      'no concentration first: weighing would not help',
      { concentration: null, weightKg: null },
      'mg',
      'noConcentration',
    ],
    ['no weight', { concentration, weightKg: null }, 'mg', 'noWeight'],
    ['units that do not match', { concentration, weightKg: 4.2 }, 'iu', 'units'],
    ['nothing', { concentration, weightKg: 4.2 }, 'mcg', undefined],
    ['nothing before a unit is known', { concentration, weightKg: 4.2 }, undefined, undefined],
  ] as const)('%s', (_, basis, unit, refusal) => {
    expect(doseRefusal(basis, unit)).toBe(refusal)
  })
})

describe('the usual dose and its maximum', () => {
  const any = { route: null, usualPerKg: 0.05, maxPerKg: 0.1, unit: 'mg' } as const
  const injected = { route: 'subcutaneous', usualPerKg: 200, maxPerKg: null, unit: 'mcg' } as const

  it('is the route’s own, else the one for any route, else none', () => {
    expect(usualDoseFor([any, injected], 'subcutaneous')).toBe(injected)
    expect(usualDoseFor([any, injected], 'oral')).toBe(any)
    expect(usualDoseFor([any, injected], undefined)).toBe(any)
    expect(usualDoseFor([injected], 'oral')).toBeUndefined()
  })

  it('warns above the maximum, in whichever unit, and not at it', () => {
    expect(isAboveMax({ perKg: 0.1, unit: 'mg' }, any)).toBe(false)
    expect(isAboveMax({ perKg: 0.11, unit: 'mg' }, any)).toBe(true)
    expect(isAboveMax({ perKg: 110, unit: 'mcg' }, any)).toBe(true)
    expect(isAboveMax({ perKg: 9999, unit: 'mcg' }, injected)).toBe(false)
    expect(isAboveMax({ perKg: 1, unit: 'mg' }, undefined)).toBe(false)
  })

  it('warns of an amount above it, typed or rounded up, but not of what rounding adds to a dose at it', () => {
    const cat = { weightKg: 4.257, concentration: { amount: 0.5, unit: 'mg' } } as const
    // 0.8514 ml is the maximum; 0.86 ml is what it could be rounded to.
    expect(isAmountAboveMax(0.86, cat, any)).toBe(false)
    expect(isAmountAboveMax(0.9, cat, any)).toBe(true)
    // 0.006 ml, below what can be measured: 0.01 ml is 0.17 mg per kg.
    expect(isAmountAboveMax(0.01, { ...cat, weightKg: 0.03 }, any)).toBe(true)
    expect(isAmountAboveMax(0.9, { ...cat, concentration: { amount: 500, unit: 'mcg' } }, any)).toBe(true)
    expect(isAmountAboveMax(0.9, { ...cat, concentration: { amount: 5, unit: 'iu' } }, any)).toBe(false)
    expect(isAmountAboveMax(900, cat, injected)).toBe(false)
  })

  it('a weight is old after 30 days', () => {
    const now = new Date('2026-10-31T10:00:00Z')
    expect(isOldWeight('2026-10-01T10:00:00.000Z', now)).toBe(false)
    expect(isOldWeight('2026-10-01T09:59:59.000Z', now)).toBe(true)
  })
})
