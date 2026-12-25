import { z } from 'zod'
import { MedicineRoute } from './medicine-routes.js'
import type { StockUnit } from './products.js'

/**
 * The dose calculator (spec #41, "The dose calculator"; stories 14 to 25; #44; RX-5): the weight in kilograms times the
 * dose per kg, divided by the concentration, the active substance in one stock unit. Worked out here alone: the visit
 * page shows it while the dose is typed, and the API stores its own result from the weight, the species and the
 * concentration it reads itself.
 */

/**
 * What an active substance is measured in, for a concentration and a dose per kg: micrograms, milligrams, grams,
 * international units. Plain letters rather than the symbol, since the micro sign has two code points that look the
 * same and an operator's file may hold either.
 */
export const SUBSTANCE_UNITS = ['mcg', 'mg', 'g', 'iu'] as const
export const SubstanceUnit = z.enum(SUBSTANCE_UNITS)
export type SubstanceUnit = z.infer<typeof SubstanceUnit>

/** A mass in micrograms; an international unit is no mass and converts to nothing else. */
const micrograms: Record<SubstanceUnit, number | null> = { mcg: 1, mg: 1000, g: 1_000_000, iu: null }

/** How many `to` there are in one `from`; undefined when neither converts to the other. */
function conversion(from: SubstanceUnit, to: SubstanceUnit): number | undefined {
  if (from === to) return 1
  const [one, other] = [micrograms[from], micrograms[to]]
  return one === null || other === null ? undefined : one / other
}

/** Steps in one stock unit: what can be measured out, 0.01 ml or a quarter tablet. */
const stepsIn: Record<StockUnit, number> = { ml: 100, gram: 100, tablet: 4, ampoule: 100, piece: 100 }

/** Past the noise binary fractions leave (4.2 × 0.05 ÷ 0.5 is 0.42000000000000004). */
const exact = (value: number) => Number(value.toPrecision(12))

/**
 * A dose in stock units: `amount` as worked out, not rounded, and `offered`, the nearest amount that can be measured
 * out, null when that would be nothing. Undefined when the dose's unit and the concentration's do not match.
 */
export function calculateDose(input: {
  weightKg: number
  dosePerKg: number
  doseUnit: SubstanceUnit
  concentration: number
  concentrationUnit: SubstanceUnit
  stockUnit: StockUnit
}): { amount: number; offered: number | null } | undefined {
  const factor = conversion(input.doseUnit, input.concentrationUnit)
  if (factor === undefined) return undefined
  const amount = exact((input.weightKg * input.dosePerKg * factor) / input.concentration)
  return { amount, offered: offeredDose(amount, input.stockUnit) }
}

/** The nearest dose that can be measured out to one worked out; null when that would be nothing. */
export function offeredDose(amount: number, stockUnit: StockUnit): number | null {
  const steps = Math.round(exact(amount * stepsIn[stockUnit]))
  return steps === 0 ? null : steps / stepsIn[stockUnit]
}

/** Why no dose can be worked out; undefined when one can, as far as is known before the dose's unit is. */
export function doseRefusal(
  basis: { concentration: { unit: SubstanceUnit } | null; weightKg: number | null },
  doseUnit?: SubstanceUnit,
): 'noConcentration' | 'noWeight' | 'units' | undefined {
  if (!basis.concentration) return 'noConcentration'
  if (basis.weightKg === null) return 'noWeight'
  if (doseUnit && conversion(doseUnit, basis.concentration.unit) === undefined) return 'units'
  return undefined
}

/** GET /api/p/{practiceId}/visits/{visitId}/dose-basis query: the drug a dose is worked out for. */
export const DoseBasisQuery = z.object({
  /** The product. */
  productId: z.uuid(),
})
export type DoseBasisQuery = z.infer<typeof DoseBasisQuery>

/** GET /api/p/{practiceId}/visits/{visitId}/dose-basis response: what the calculator starts from. */
export const DoseBasis = z.object({
  /** The newest weight of this visit, else the patient's newest; null when there is none. */
  weight: z
    .object({
      kg: z.number().positive(),
      /** UTC instant, shown in the practice's time zone. */
      occurredAt: z.iso.datetime(),
      /** false: the patient's newest from an earlier visit. */
      onThisVisit: z.boolean(),
    })
    .nullable(),
  /** The active substance in one stock unit; null when the product has none. */
  concentration: z.object({ amount: z.number().positive(), unit: SubstanceUnit }).nullable(),
  /** The usual and the maximum dose per kg for the patient's species, one for each route or one for any. */
  doses: z.array(
    z.object({
      /** null: for any route without its own. */
      route: MedicineRoute.nullable(),
      /** The dose per kg the calculator starts from, in `unit`. */
      usualPerKg: z.number().positive(),
      /** Above it the calculator warns (PT-3); null when the product names none. */
      maxPerKg: z.number().positive().nullable(),
      unit: SubstanceUnit,
    }),
  ),
})
export type DoseBasis = z.infer<typeof DoseBasis>

/** The usual dose for a route: its own, else the one for any; undefined when the product has neither. */
export const usualDoseFor = (doses: DoseBasis['doses'], route: MedicineRoute | undefined) =>
  doses.find((dose) => dose.route !== null && dose.route === route) ?? doses.find((dose) => dose.route === null)

/** A weight that is this many days old is worth taking again (spec #41, story 16). */
const WEIGHT_GOOD_FOR_DAYS = 30
export const isOldWeight = (occurredAt: string, now: Date) =>
  now.getTime() - new Date(occurredAt).getTime() > WEIGHT_GOOD_FOR_DAYS * 24 * 60 * 60 * 1000

/** A dose of the active substance for each kilogram of weight. */
export const DosePerKg = z.object({
  /** How much for each kilogram, in `unit`. */
  perKg: z.number().positive().max(99_999),
  /** What the active substance is measured in. */
  unit: SubstanceUnit,
})
export type DosePerKg = z.infer<typeof DosePerKg>

/**
 * What a dose saved with the calculator, on a prescription's line or given at a visit, says of it. The API reads the
 * weight, the species and the concentration itself, and keeps its own result; one that is no longer what the person was
 * shown answers 409 (a colleague recorded another weight), so a dose is never kept beside a calculation it did not
 * come from.
 */
export const NewDoseCalculation = DosePerKg.extend({
  /** The result the person was shown, in the product's stock unit and not rounded. */
  shown: z.number().positive(),
})
export type NewDoseCalculation = z.infer<typeof NewDoseCalculation>

/** The calculation a dose came from, as stored: every input, and the result before rounding. */
export const DoseCalculation = z.object({
  /** The weight as it was when the dose was worked out; a later one does not change it (PT-2). */
  weightKg: z.number().positive(),
  /** The dose per kg, in `unit`. */
  perKg: z.number().positive(),
  unit: SubstanceUnit,
  /** The active substance in one stock unit, as it was then. */
  concentration: z.object({ amount: z.number().positive(), unit: SubstanceUnit }),
  /** The result, in the product's stock unit and not rounded. */
  amount: z.number().positive(),
})
export type DoseCalculation = z.infer<typeof DoseCalculation>

/** Whether a dose per kg is above the maximum for the species, whichever unit either is in (PT-3); a warning, never a refusal. */
export function isAboveMax(dose: DosePerKg, usual: DoseBasis['doses'][number] | undefined): boolean {
  return share(dose, usual) > 1
}

/** What rounding to an amount that can be measured may add to the maximum before it is worth a warning. */
const ROUNDING = 1.05

/**
 * Whether an amount to give, in stock units, is above the maximum, however it was arrived at: typed by hand, or rounded
 * up from a dose below it, which for a very small patient can be a good deal more.
 */
export function isAmountAboveMax(
  amount: number,
  from: { weightKg: number; concentration: { amount: number; unit: SubstanceUnit } },
  usual: DoseBasis['doses'][number] | undefined,
): boolean {
  const perKg = (amount * from.concentration.amount) / from.weightKg
  return share({ perKg, unit: from.concentration.unit }, usual) > ROUNDING
}

/** A dose per kg as a share of the maximum; nothing where there is no maximum to compare it with. */
function share(dose: DosePerKg, usual: DoseBasis['doses'][number] | undefined): number {
  const factor = usual && conversion(dose.unit, usual.unit)
  if (!usual || usual.maxPerKg === null || factor === undefined) return 0
  return exact((dose.perKg * factor) / usual.maxPerKg)
}
