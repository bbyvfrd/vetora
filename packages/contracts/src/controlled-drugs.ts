import { z } from 'zod'
import { DAY_MS } from './days.js'
import { Descriptions } from './descriptions.js'
import { CalendarDay, PracticePath } from './practice.js'
import { Batch, StockUnit } from './products.js'
import { ClientName, StaffName } from './visit-parts.js'

/**
 * The controlled drug register (docs/domain.md §8.3: RX-2, RX-4; ADR 0011; spec #54, "Contracts and routes"; stories 10
 * to 14; #56): per controlled drug and location, one numbered entry for every movement of its stock, read for a period.
 */

/** GET /api/p/{practiceId}/controlled-drugs response: the practice's controlled drugs, in use or not any more. */
export const ControlledDrugs = z.object({
  /** In no order: the page sorts them by name in its language. */
  drugs: z.array(
    z.object({
      /** The product's. */
      id: z.uuid(),
      /** The product's names and strength as they are now. */
      names: Descriptions,
      strength: z.string().nullable(),
      /** What the register counts it in. */
      unit: StockUnit,
      /** The register's balance at the request's location now: all of its batches together. */
      balance: z.number().nonnegative(),
    }),
  ),
})
export type ControlledDrugs = z.infer<typeof ControlledDrugs>

export const ControlledDrugPath = PracticePath.extend({ productId: z.uuid() })
export type ControlledDrugPath = z.infer<typeof ControlledDrugPath>

/** The longest period read at once: a year and its leap day. */
export const REGISTER_DAYS_MAX = 366

/** Whether the register is read from `from` to `to`, two `YYYY-MM-DD` days: in order, and not above the longest period. */
export function isRegisterPeriod({ from, to }: { from: string; to: string }): boolean {
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1
  return days >= 1 && days <= REGISTER_DAYS_MAX
}

/** The period of a register, both days in it, in the practice's time zone. */
export const RegisterPeriod = z
  .object({
    /** The first day, `YYYY-MM-DD`. */
    from: CalendarDay,
    /** The last day, `YYYY-MM-DD`. */
    to: CalendarDay,
  })
  .refine(isRegisterPeriod, { message: `from 1 to ${REGISTER_DAYS_MAX} days, the last not before the first` })
export type RegisterPeriod = z.infer<typeof RegisterPeriod>

/** Why stock moved. */
export const STOCK_MOVEMENT_KINDS = [
  'receipt',
  'dispense',
  'sale',
  'administration',
  'adjustment',
  'count',
  'return',
  'write_off',
  'transfer',
] as const
export const StockMovementKind = z.enum(STOCK_MOVEMENT_KINDS)
export type StockMovementKind = z.infer<typeof StockMovementKind>

/** One movement of a controlled drug, as the register holds it: written by the database, never changed (RX-4). */
export const RegisterEntry = z.object({
  /** Its number in this drug's register at this location: 1, 2, 3 and on, with none missing. */
  number: z.int().positive(),
  kind: StockMovementKind,
  /** A UTC instant, shown in the practice's time zone. */
  occurredAt: z.iso.datetime(),
  /** What came in is positive, what left negative, in the drug's stock unit. */
  quantity: z.number(),
  /** What was left at the location after it. */
  balanceAfter: z.number().nonnegative(),
  /** The batch it came into or out of. */
  batch: Batch,
  /** The delivery it came with, as far as it was recorded; null for anything but a delivery. */
  delivery: z.object({ supplier: z.string().nullable(), documentNumber: z.string().nullable() }).nullable(),
  /** The visit it was dispensed or given at (RX-2); null for anything else. */
  visit: z
    .object({
      id: z.uuid(),
      /** Whether the visit is completed: until then its record can still change. */
      completed: z.boolean(),
      patient: z.object({ id: z.uuid(), name: z.string() }),
      client: ClientName,
    })
    .nullable(),
  /** What the patient received of it, when given in the room: the rest of `quantity` was discarded. */
  dose: z.number().positive().nullable(),
  /** Who dispensed, gave or received it (IN-1). */
  signedBy: StaffName,
})
export type RegisterEntry = z.infer<typeof RegisterEntry>

/** GET /api/p/{practiceId}/controlled-drugs/{productId}/entries response: the drug's register for the period. */
export const DrugRegister = z.object({
  /** What was at the location before the first entry. */
  balanceBefore: z.number().nonnegative(),
  /** From the period's first entry to its last, every number between the two. */
  entries: z.array(RegisterEntry),
  /** What was at the location after the last entry. */
  balanceAfter: z.number().nonnegative(),
})
export type DrugRegister = z.infer<typeof DrugRegister>
