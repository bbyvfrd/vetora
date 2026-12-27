import { z } from 'zod'

/** What the renderer is configured with, checked once as it starts (spec 0001, "Configuration and secrets"). It has no secrets. */
const schema = z.object({
  PORT: z.coerce.number().int().positive().default(3100),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** A Chromium to print with in place of the one Playwright pins. */
  CHROMIUM_PATH: z.string().min(1).optional(),
})

export const config = schema.parse(process.env)
