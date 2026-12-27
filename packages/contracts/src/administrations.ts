import { z } from 'zod'
import { Descriptions } from './descriptions.js'
import { DoseCalculation, NewDoseCalculation } from './dose.js'
import { MedicineRoute } from './medicine-routes.js'
import { stockAmount } from './prescriptions.js'
import { ProtocolName, ScheduledGiving } from './preventive.js'
import { Batch, StockUnit } from './products.js'
import { VisitPath } from './visit-parts.js'

/**
 * What was given to the patient at a visit (docs/domain.md §7.3: Administration, shown as Given in the room; spec #41,
 * "Dispensing, giving and the invoice"; stories 54 to 62; #46): a drug with its dose and route, or a consumable used.
 */

/** Counted in whole ones on the shelf: part of one given takes all of it. */
const taken: Record<StockUnit, (dose: number) => number> = {
  ml: (dose) => dose,
  gram: (dose) => dose,
  tablet: Math.ceil,
  ampoule: Math.ceil,
  piece: Math.ceil,
}

/** The quantity a dose takes from stock, always editable (stories 58 and 59): exact in ml and grams, else rounded up to whole. */
export const takenForDose = (dose: number, unit: StockUnit): number => taken[unit](dose)

/** The path of what is given: its id, a UUID v7 the client generates, at its visit. */
export const AdministrationPath = VisitPath.extend({ administrationId: z.uuidv7() })
export type AdministrationPath = z.infer<typeof AdministrationPath>

/** PUT /api/p/{practiceId}/visits/{visitId}/administrations/{administrationId} request. */
export const NewAdministration = z.object({
  /** An active drug or consumable. */
  productId: z.uuid(),
  /** The batch it comes from: one of the product's, usable at the branch today. */
  lotId: z.uuid(),
  /**
   * How a drug was given: the dose the patient received, in its stock unit, and the route; null for a consumable. With
   * `calculation` when the dose was worked out, also when it was changed after (#47).
   */
  given: z.object({ dose: stockAmount, route: MedicineRoute, calculation: NewDoseCalculation.optional() }).nullable(),
  /** What left the lot, in the product's stock unit: a whole ampoule when part of one was given. */
  quantity: stockAmount,
  /** Given on a schedule (#91): recorded with when the next one is due. A drug's alone. */
  schedule: ScheduledGiving.optional(),
})
export type NewAdministration = z.infer<typeof NewAdministration>

/** Something given, as the visit page's table shows it. */
export const Administration = z.object({
  id: z.uuid(),
  productId: z.uuid(),
  /** The product's names and strength as they are now. */
  names: Descriptions,
  strength: z.string().nullable(),
  /** What the dose and the quantity are counted in. */
  unit: StockUnit,
  /** The dose and the route of a drug, and what the dose was worked out from, when it was; null for a consumable. */
  given: z
    .object({
      dose: z.number().positive(),
      route: MedicineRoute,
      calculation: DoseCalculation.nullable(),
    })
    .nullable(),
  /** What left the batch. */
  quantity: z.number().positive(),
  batch: Batch,
  /** What it was given under, and when the next one is due; null when it was not on a schedule (#91). */
  schedule: z.object({ protocol: ProtocolName, nextDueOn: z.iso.date().nullable() }).nullable(),
  /** Who recorded it. */
  givenBy: z.object({ id: z.uuid(), displayName: z.string() }),
  /** A UTC instant, shown in the practice's time zone. */
  givenAt: z.iso.datetime(),
})
export type Administration = z.infer<typeof Administration>

/** What was given at a visit, first to last; Give answers the same. */
export const VisitAdministrations = z.object({ administrations: z.array(Administration) })
export type VisitAdministrations = z.infer<typeof VisitAdministrations>
