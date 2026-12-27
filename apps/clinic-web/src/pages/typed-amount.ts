import { type Currency, NewPayment } from '@vetora/contracts'
import { parseMinorUnits } from '@vetora/ui'
import { z } from 'zod'

/** Money as it is typed, read to minor units in the design system's money wrapper (IN-4). */
export const typedMoney = (currency: Currency) =>
  z.string().transform((text, ctx) => {
    const minor = parseMinorUnits(text, currency)
    if (minor === null) {
      ctx.addIssue({ code: 'custom', message: 'not an amount' })
      return z.NEVER
    }
    return minor
  })

/** The typed amount of a payment or a refund, held to what one can be. */
export const typedAmount = (currency: Currency) => typedMoney(currency).pipe(NewPayment.shape.amountMinor)
