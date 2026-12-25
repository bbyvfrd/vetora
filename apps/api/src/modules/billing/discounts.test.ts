import { describe, expect, it } from 'vitest'
import { splitDiscount } from './discounts.js'

/** The split of an invoice wide discount over its lines (#60; spec 0002, "Value sourcing": Give a discount). */
describe('splitDiscount', () => {
  it.each([
    ['in proportion', 1000n, [7500n, 2500n], [750n, 250n]],
    ['the unit left over to the largest remainder', 100n, [1000n, 1000n, 2000n, 3000n], [14n, 14n, 29n, 43n]],
    ['the earlier line first in a tie', 100n, [500n, 500n, 500n], [34n, 33n, 33n]],
    ['a line that comes to nothing takes none', 10n, [0n, 300n], [0n, 10n]],
    ['the whole of it leaves every line at nothing', 333n, [100n, 200n, 33n], [100n, 200n, 33n]],
    ['nothing over lines that come to nothing', 0n, [0n, 0n], [0n, 0n]],
  ])('%s', (_, total, gross, parts) => {
    expect(splitDiscount(total, gross)).toEqual(parts)
    expect(parts.reduce((sum, part) => sum + part, 0n)).toBe(total)
  })
})
