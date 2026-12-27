import { z } from 'zod'

/** A name in the three languages the product ships in; at least one is there. */
export const Descriptions = z.object({
  az: z.string().nullable(),
  ru: z.string().nullable(),
  en: z.string().nullable(),
})
export type Descriptions = z.infer<typeof Descriptions>

/** The same as a person writes it: none longer than `max`, one language at least. */
export const NamesInput = (max: number) => {
  const text = z.string().trim().min(1).max(max).nullable()
  return z
    .object({ az: text, ru: text, en: text })
    .refine((names) => Object.values(names).some(Boolean), { message: 'A name in one language at least' })
}
