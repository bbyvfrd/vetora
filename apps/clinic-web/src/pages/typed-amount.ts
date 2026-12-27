import { type Currency, NewPayment } from '@vetora/contracts'
import { parseMinorUnits } from '@vetora/ui'
import { z } from 'zod'

/** The typed amount of a payment or a refund, read to minor units in the design system's money wrapper (IN-4), then held to what one can be. */
export const typedAmount = (currency: Currency) =>
  z
    .string()
    .transform((text, ctx) => {
      const minor = parseMinorUnits(text, currency)
      if (minor === null) {
        ctx.addIssue({ code: 'custom', message: 'not an amount' })
        return z.NEVER
      }
      return minor
    })
    .pipe(NewPayment.shape.amountMinor)
