import { parseNumber } from '@vetora/ui'
import { z } from 'zod'
import { exactNumber } from '../units'

/** A form's typed number, read as the language writes it; pipe it into the contract's own bounds. */
export const typedNumber = z.string().transform((text, ctx) => {
  const value = parseNumber(text)
  if (value === null) {
    ctx.addIssue({ code: 'custom', message: 'not a number' })
    return z.NEVER
  }
  return value
})

/** The same, or blank for none. */
export const numberOrBlank = <Bounds extends z.ZodType<number, number>>(bounds: Bounds) =>
  z
    .string()
    .trim()
    .pipe(
      z
        .literal('')
        .transform(() => null)
        .or(typedNumber.pipe(bounds)),
    )

/** A stored number as its field shows it; nothing where there is none. */
export const asTyped = (value: number | null | undefined) => (value == null ? '' : exactNumber(value))
