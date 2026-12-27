import { z } from 'zod'
import { StaffRole } from './staff.js'

/**
 * The lock on a shared computer (ADR 0019; #103): who may open it, and opening it as oneself with a PIN.
 */

/** GET /api/lock/people response: the people of the practice who have a PIN. */
export const LockPeople = z.object({
  /** The practice's display name. */
  clinic: z.string(),
  people: z.array(z.object({ id: z.uuid(), displayName: z.string(), roles: z.array(StaffRole) })),
})
export type LockPeople = z.infer<typeof LockPeople>

/** POST /api/lock/open request: who goes on at the computer. */
export const Unlock = z.object({
  personId: z.uuid(),
  pin: z.string().trim().min(1).max(20),
})
export type Unlock = z.infer<typeof Unlock>
