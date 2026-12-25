import { parseNumber } from '@vetora/ui'
import { z } from 'zod'

/** A form's typed number, read as the language writes it; pipe it into the contract's own bounds. */
export const typedNumber = z.string().transform((text, ctx) => {
  const value = parseNumber(text)
  if (value === null) {
    ctx.addIssue({ code: 'custom', message: 'not a number' })
    return z.NEVER
  }
  return value
})
