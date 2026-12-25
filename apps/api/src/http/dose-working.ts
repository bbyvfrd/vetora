import type { NewDoseCalculation } from '@vetora/contracts'
import { doseWeight } from '../modules/clinical-record/index.js'
import { speciesOf } from '../modules/patient/index.js'
import type { DoseWorking } from '../modules/prescription-dispensing/index.js'

/**
 * What a request with a dose per kg is worked out from (RX-5; spec #41, "The dose calculator"), for a prescription's
 * line (#44) and for something given at a visit (#47): the weight and the species are read here, never taken from the
 * browser.
 */

/** The two refusals of a dose, in the words of the problem's title. */
export const NO_DOSE = 'The dose cannot be worked out: no weight, no concentration, or units that do not match'
export const DOSE_MOVED = 'The dose comes out otherwise than it was shown: the weight or the concentration has changed'

/**
 * A dose as asked for, its dose per kg, when it has one, joined by the visit's weight now and the patient's species.
 * Undefined when the patient has no weight.
 */
export async function withWorking<Asked extends { calculation?: NewDoseCalculation }>(
  visit: { id: string; patientId: string } | undefined,
  { calculation, ...asked }: Asked,
): Promise<(Omit<Asked, 'calculation'> & { calculation?: DoseWorking }) | undefined> {
  // With no visit there is no prescription either, which the change itself answers.
  if (!calculation || !visit) return asked
  const weight = await doseWeight(visit)
  const speciesId = await speciesOf(visit.patientId)
  return weight && speciesId ? { ...asked, calculation: { weight, speciesId, ...calculation } } : undefined
}
