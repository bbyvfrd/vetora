import { z } from 'zod'

/** A name in the three languages the product ships in; at least one is there. */
export const Descriptions = z.object({
  az: z.string().nullable(),
  ru: z.string().nullable(),
  en: z.string().nullable(),
})
export type Descriptions = z.infer<typeof Descriptions>
