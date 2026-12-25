import { z } from 'zod'
import { Descriptions } from './descriptions.js'
import { DoseCalculation, NewDoseCalculation } from './dose.js'
import { MedicineRoute } from './medicine-routes.js'
import { PracticeHeaders, PracticePath, VersionTag } from './practice.js'
import { StockUnit } from './products.js'

/**
 * A visit's prescriptions (spec #41, "Prescription behaviour"; stories 26 to 40; #43). A draft is created with its
 * first line by a `PUT` on an id the client generates, so a retry changes nothing; every later change carries the
 * prescription's version in `If-Match` and is refused with 412 when another change came first (spec 0001, "API
 * conventions"). Issued, it is frozen, except to cancel it with a reason.
 */

/** How often a medicine is given. */
export const FREQUENCIES = [
  'once',
  'once_a_day',
  'twice_a_day',
  'three_times_a_day',
  'four_times_a_day',
  'every_other_day',
  'weekly',
] as const
export const Frequency = z.enum(FREQUENCIES)
export type Frequency = z.infer<typeof Frequency>

/** How many doses fall within `days`, the first on day one: every other day for 7 days is 4, weekly for 14 is 2. */
const dosesWithin: Record<Frequency, (days: number) => number> = {
  once: () => 1,
  once_a_day: (days) => days,
  twice_a_day: (days) => days * 2,
  three_times_a_day: (days) => days * 3,
  four_times_a_day: (days) => days * 4,
  every_other_day: (days) => Math.ceil(days / 2),
  weekly: (days) => Math.ceil(days / 7),
}

/** Rounded up, past the noise binary fractions leave (0.1 × 3 is 0.30000000000000004). */
const roundedUp = (value: number) => Math.ceil(Number(value.toFixed(9)))

/**
 * The quantity a line suggests, always editable (spec #41, "Prescription behaviour"; story 29): the dose times the
 * doses within the days, rounded up to a whole stock unit, then up to whole packs when the product has a pack size.
 */
export function suggestedQuantity(line: {
  /** In stock units. */
  dose: number
  frequency: Frequency
  days: number
  /** Stock units in a pack, when it is sold in packs. */
  packSize?: number | null
}): number {
  const units = roundedUp(line.dose * dosesWithin[line.frequency](line.days))
  if (!line.packSize) return units
  return Number((roundedUp(units / line.packSize) * line.packSize).toFixed(9))
}

/** The path of a prescription: its id, a UUID v7 the client generates when it creates the draft. */
export const PrescriptionPath = PracticePath.extend({ prescriptionId: z.uuidv7() })
export type PrescriptionPath = z.infer<typeof PrescriptionPath>

/** The path of a line of a prescription: its id, a UUID v7 the client generates when it adds the line. */
export const PrescriptionLinePath = PrescriptionPath.extend({ lineId: z.uuidv7() })
export type PrescriptionLinePath = z.infer<typeof PrescriptionLinePath>

/** The headers of a change to a prescription: the practice's, and the version the change was made against. */
export const PrescriptionChangeHeaders = PracticeHeaders.extend({
  /** The prescription's version as the person last read it, `"3"`: a change made against an older one answers 412. */
  'if-match': VersionTag,
})
export type PrescriptionChangeHeaders = z.infer<typeof PrescriptionChangeHeaders>

/** A year: longer than any course written on one prescription, and short enough to catch a mistyped number. */
const MAX_DAYS = 365

/** An amount of a product in its stock unit, to a thousandth: as fine as the screens write a number. */
export const stockAmount = z.number().positive().max(9999).multipleOf(0.001)

const directions = {
  /** One dose, in the product's stock unit: half a tablet is 0.5. */
  dose: stockAmount,
  route: MedicineRoute,
  frequency: Frequency,
  /** For how many days; null only for a medicine given once. */
  days: z.int().positive().max(MAX_DAYS).nullable(),
  /** How much to supply, in the product's stock unit. */
  quantity: stockAmount,
  /** A free note such as "with food"; blank when there is none. */
  note: z.string().trim().max(500),
  /** true: supplied by the clinic; false: to buy at a pharmacy. */
  suppliedByClinic: z.boolean(),
}

const daysUnlessOnce = (line: { frequency: Frequency; days: number | null }) =>
  line.frequency === 'once' || line.days !== null
const daysNeeded = { path: ['days'], message: 'needed unless it is given once' }

/** How a line's medicine is given and how much of it, everything of the line but its product. */
export const LineDirections = z.object(directions).refine(daysUnlessOnce, daysNeeded)
export type LineDirections = z.infer<typeof LineDirections>

/**
 * A line as it is written: with the calculator, the dose per kg the dose was worked out from. Left out, a new line has
 * no calculation, and a changed one keeps the one it has (#44).
 */
const written = { ...directions, calculation: NewDoseCalculation.optional() }

/** PUT …/prescriptions/{prescriptionId}/lines/{lineId}/directions request. */
export const LineChange = z.object(written).refine(daysUnlessOnce, daysNeeded)
export type LineChange = z.infer<typeof LineChange>

/** PUT …/prescriptions/{prescriptionId}/lines/{lineId} request: the medication and how it is given. */
export const NewPrescriptionLine = z.object({ productId: z.uuid(), ...written }).refine(daysUnlessOnce, daysNeeded)
export type NewPrescriptionLine = z.infer<typeof NewPrescriptionLine>

/** PUT /api/p/{practiceId}/prescriptions/{prescriptionId} request: a visit's draft prescription with its first line. */
export const NewPrescription = z.object({
  visitId: z.uuid(),
  line: z.object({ id: z.uuidv7(), productId: z.uuid(), ...written }).refine(daysUnlessOnce, daysNeeded),
})
export type NewPrescription = z.infer<typeof NewPrescription>

/** POST …/prescriptions/{prescriptionId}/cancel request: why an issued prescription is withdrawn. */
export const PrescriptionCancel = z.object({ reason: z.string().trim().min(1).max(500) })
export type PrescriptionCancel = z.infer<typeof PrescriptionCancel>

/** The path of a dispense: its id, a UUID v7 the client generates, on the line it hands over. */
export const DispensePath = PrescriptionLinePath.extend({ dispenseId: z.uuidv7() })
export type DispensePath = z.infer<typeof DispensePath>

/** PUT …/prescriptions/{prescriptionId}/lines/{lineId}/dispenses/{dispenseId} request (#45): which lot, and how much of it. */
export const NewDispense = z.object({ lotId: z.uuid(), quantity: stockAmount })
export type NewDispense = z.infer<typeof NewDispense>

/** draft while lines are written; issued by a veterinarian, frozen from then on; cancelled with a reason. */
export const PrescriptionStatus = z.enum(['draft', 'issued', 'cancelled'])
export type PrescriptionStatus = z.infer<typeof PrescriptionStatus>

/** A prescription as the visit page's card shows it, every change to it answering the same. Removed lines are left out. */
export const Prescription = z.object({
  id: z.uuid(),
  visitId: z.uuid(),
  status: PrescriptionStatus,
  /** What the next change sends back in `If-Match`. */
  version: z.number().int().positive(),
  /** Who issued it; while a draft, who started it. */
  prescriber: z.object({ id: z.uuid(), displayName: z.string() }),
  /** UTC instants, shown in the practice's time zone. */
  issuedAt: z.iso.datetime().nullable(),
  cancelledAt: z.iso.datetime().nullable(),
  cancelReason: z.string().nullable(),
  lines: z.array(
    z.object({
      id: z.uuid(),
      productId: z.uuid(),
      names: Descriptions,
      strength: z.string().nullable(),
      /** Handed over by an assistant or a veterinarian alone (`dispenseControlled`). */
      isControlled: z.boolean(),
      /** What the dose and the quantity are counted in. */
      unit: StockUnit,
      dose: z.number().positive().nullable(),
      route: MedicineRoute.nullable(),
      frequency: Frequency.nullable(),
      days: z.int().positive().nullable(),
      quantity: z.number().positive(),
      /** How much of the quantity was dispensed so far (#45); zero for a line to buy at a pharmacy. */
      dispensed: z.number().nonnegative(),
      note: z.string(),
      suppliedByClinic: z.boolean(),
      /** The calculation in force, the newest; null for a dose typed without one. */
      calculation: DoseCalculation.nullable(),
    }),
  ),
})
export type Prescription = z.infer<typeof Prescription>

/**
 * GET /api/p/{practiceId}/visits/{visitId}/prescriptions response: the visit's prescriptions, oldest first. A draft
 * cancelled with its visit was never issued and is left out.
 */
export const VisitPrescriptions = z.object({ prescriptions: z.array(Prescription) })
export type VisitPrescriptions = z.infer<typeof VisitPrescriptions>
