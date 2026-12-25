import { addMedicineLine } from '../billing/index.js'
import { type MedicineAct, moveOut } from '../inventory/index.js'

/**
 * What a dispense and an administration both do once written (spec #41, "Dispensing, giving and the invoice"): take the
 * quantity out of the lot, then charge it on the visit's draft, which lockVisitDraft() locked before the act was
 * written. In this order for both, so that two people working on one visit never wait for each other in a circle.
 */
export async function takeAndCharge(
  invoiceId: string,
  act: MedicineAct,
  taken: { productId: string; lotId: string; quantity: number },
): Promise<void> {
  await moveOut(act, taken)
  await addMedicineLine(invoiceId, act, taken)
}
