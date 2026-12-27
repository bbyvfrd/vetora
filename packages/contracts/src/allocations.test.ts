import { describe, expect, it } from 'vitest'
import { allocatePayment, owedInAll, splitRefund } from './allocations.js'

/** What an amount settles, and what is owed in all (#61; BL-5). */
describe('allocatePayment and owedInAll', () => {
  const owed = [
    { invoiceId: 'this', remainderMinor: 6000 },
    { invoiceId: 'settled', remainderMinor: 0 },
    { invoiceId: 'older', remainderMinor: 4000 },
  ]
  it.each([
    ['part of the first', 2500, { this: 2500 }, { this: 3500, older: 4000 }, 0],
    ['the first in full and part of the next', 7000, { this: 6000, older: 1000 }, { older: 3000 }, 0],
    ['everything, with a rest', 12_050, { this: 6000, older: 4000 }, {}, 2050],
    ['nothing', 0, {}, { this: 6000, older: 4000 }, 0],
  ])('%s', (_, amount, allocated, rest, left) => {
    const settled = allocatePayment(amount, owed)
    expect(Object.fromEntries(settled.allocations.map((item) => [item.invoiceId, item.amountMinor]))).toEqual(allocated)
    expect(Object.fromEntries(settled.owed.map((item) => [item.invoiceId, item.remainderMinor]))).toEqual(rest)
    expect(settled.leftMinor).toBe(left)
  })

  it.each([
    ['less than what no invoice took', 1000, 1000, {}, 0],
    ['that and part of the first settled', 4500, 1500, { this: 3000 }, 0],
    ['all of it', 11_500, 1500, { this: 6000, older: 4000 }, 0],
    ['more than there is', 11_501, 1500, { this: 6000, older: 4000 }, 1],
  ])('a refund takes %s', (_, amount, unused, released, above) => {
    const taken = splitRefund(amount, 1500, owed)
    expect(taken.fromUnusedMinor).toBe(unused)
    expect(Object.fromEntries(taken.released.map((item) => [item.invoiceId, item.amountMinor]))).toEqual(released)
    expect(taken.aboveMinor).toBe(above)
  })

  it('what is owed in all is what the invoices lack less what was paid ahead, below zero when that is more', () => {
    expect(owedInAll(owed, 1500)).toBe(8500)
    expect(owedInAll([], 1500)).toBe(-1500)
  })
})
