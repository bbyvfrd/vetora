import { describe, expect, it } from 'vitest'
import { type Frequency, LineDirections, suggestedQuantity } from './prescriptions.js'

describe('the suggested quantity of a prescription line (#43; spec #41, story 29)', () => {
  it.each<[string, { dose: number; frequency: Frequency; days: number; packSize?: number | null }, number]>([
    ['1 tablet twice a day for 7 days', { dose: 1, frequency: 'twice_a_day', days: 7 }, 14],
    ['the same in packs of 10', { dose: 1, frequency: 'twice_a_day', days: 7, packSize: 10 }, 20],
    ['a product with no pack size', { dose: 1, frequency: 'twice_a_day', days: 7, packSize: null }, 14],
    ['half a tablet once a day for 5 days', { dose: 0.5, frequency: 'once_a_day', days: 5 }, 3],
    ['every other day for 7 days counts 4 doses', { dose: 1, frequency: 'every_other_day', days: 7 }, 4],
    ['weekly for 14 days counts 2', { dose: 1, frequency: 'weekly', days: 14 }, 2],
    ['once counts 1, whatever the days', { dose: 1, frequency: 'once', days: 7 }, 1],
    ['three times a day', { dose: 2, frequency: 'three_times_a_day', days: 3 }, 18],
    ['four times a day', { dose: 0.25, frequency: 'four_times_a_day', days: 2 }, 2],
    ['0.1 ml ten times is one millilitre, not two', { dose: 0.1, frequency: 'once_a_day', days: 10 }, 1],
    ['a pack that is already whole stays one', { dose: 1, frequency: 'once_a_day', days: 10, packSize: 10 }, 10],
    ['packs of a fraction', { dose: 0.4, frequency: 'once_a_day', days: 6, packSize: 2.5 }, 5],
  ])('%s', (_, line, expected) => {
    expect(suggestedQuantity(line)).toBe(expected)
  })
})

describe('the directions of a line', () => {
  const once = { dose: 1, route: 'oral', quantity: 1, note: ' with food ', suppliedByClinic: true } as const

  it('takes no days only for a medicine given once, and trims the note', () => {
    expect(LineDirections.parse({ ...once, frequency: 'once', days: null }).note).toBe('with food')
    const refused = LineDirections.safeParse({ ...once, frequency: 'twice_a_day', days: null })
    expect(refused.error?.issues.map((issue) => issue.path)).toEqual([['days']])
  })
  it('takes a dose and a quantity to a thousandth of the stock unit, never finer than a screen shows', () => {
    const parse = (amounts: object) => LineDirections.safeParse({ ...once, frequency: 'once', days: null, ...amounts })
    for (const amount of [0.001, 0.07, 0.125, 0.3, 1.1, 4.35, 1200, 8191.997, 9999]) {
      expect(parse({ dose: amount, quantity: amount }).success).toBe(true)
    }
    for (const amount of [0, -1, 1e-12, 0.0001, 0.0625, 1.0005, 10_000]) {
      expect(parse({ dose: amount }).success).toBe(false)
      expect(parse({ quantity: amount }).success).toBe(false)
    }
  })
})
