import { desc, inArray } from 'drizzle-orm'
import { calculateDose, type STOCK_UNITS } from '../../platform/db/domains.js'
import { practiceContext } from '../../platform/request-context.js'
import { doseCalculation } from './schema.js'

/**
 * How a dose was worked out (spec #41, "The dose calculator"; RX-5), kept with a prescription's line (#44) or with
 * something given at a visit (#47): the caller names the weight and the species from the Clinical Record and Patient
 * modules, the person the dose per kg, and the result is worked out here from the product's own concentration. A
 * calculation is never changed; the newest of a line is the one read.
 */

type CalculationRow = typeof doseCalculation.$inferSelect

/** What a dose is worked out from but the concentration: the weight and species the caller read, the dose per kg asked. */
export type DoseWorking = {
  weight: { observationId: string; kg: number }
  speciesId: string
  perKg: number
  unit: CalculationRow['doseUnit']
  /** The result the person was shown. */
  shown: number
}

/** A calculation as the screens show it. */
export type CalculationView = {
  weightKg: number
  perKg: number
  unit: CalculationRow['doseUnit']
  concentration: { amount: number; unit: CalculationRow['concentrationUnit'] }
  amount: number
}

/** The dose cannot be worked out: the product has no concentration, or its unit and the dose's do not match. */
export type NoDose =
  | { status: 'no-dose' }
  /** The dose comes out other than it was shown: the weight or the concentration changed meanwhile. */
  | { status: 'dose-moved' }

/** What a dose is of: a line of a prescription, or something given. */
type DoseOf = { prescriptionLineId: string } | { administrationId: string }

/** The calculation in force of each line, or of each thing given, that has one: its newest. */
export async function calculationsInForce(
  of: 'prescriptionLineId' | 'administrationId',
  ids: string[],
): Promise<Map<string, CalculationView>> {
  if (ids.length === 0) return new Map()
  const { db } = practiceContext()
  const rows = await db
    .selectDistinctOn([doseCalculation[of]])
    .from(doseCalculation)
    .where(inArray(doseCalculation[of], ids))
    .orderBy(doseCalculation[of], desc(doseCalculation.id))
  return new Map(
    rows.map((row) => [
      row[of] as string,
      {
        weightKg: row.weightKg,
        perKg: row.dosePerKg,
        unit: row.doseUnit,
        concentration: { amount: row.concentration, unit: row.concentrationUnit },
        amount: row.resultAmount,
      },
    ]),
  )
}

/** Whether a dose asked for again was worked out from the same dose per kg as the one stored, or neither was. */
export const sameWorking = (stored: CalculationView | undefined, asked: DoseWorking | undefined) =>
  stored?.perKg === asked?.perKg && stored?.unit === asked?.unit

/**
 * Keep how a dose was worked out, when it was. Refused when it cannot be, and when it comes out other than the person
 * was shown: a weight or a concentration has changed since.
 */
export async function saveCalculation(
  of: DoseOf,
  drug: { concentration: CalculationView['concentration'] | null; stockUnit: (typeof STOCK_UNITS)[number] },
  working: DoseWorking | undefined,
): Promise<NoDose | undefined> {
  if (!working) return undefined
  const { db, actor } = practiceContext()
  const { concentration, stockUnit } = drug
  const result =
    concentration &&
    calculateDose({
      weightKg: working.weight.kg,
      dosePerKg: working.perKg,
      doseUnit: working.unit,
      concentration: concentration.amount,
      concentrationUnit: concentration.unit,
      stockUnit,
    })
  if (!concentration || !result) return { status: 'no-dose' }
  if (result.amount !== working.shown) return { status: 'dose-moved' }
  await db.insert(doseCalculation).values({
    ...of,
    weightObservationId: working.weight.observationId,
    weightKg: working.weight.kg,
    speciesId: working.speciesId,
    concentration: concentration.amount,
    concentrationUnit: concentration.unit,
    dosePerKg: working.perKg,
    doseUnit: working.unit,
    resultAmount: result.amount,
    resultUnit: stockUnit,
    calculatedBy: actor.id,
  })
  return undefined
}
