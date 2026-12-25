import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { practiceContext } from '../../platform/request-context.js'
import { lockVisitDraft } from '../billing/index.js'
import { productsById } from '../inventory/index.js'
import { takeAndCharge } from './medicine-acts.js'
import { dispenseEvent, prescription, prescriptionLine } from './schema.js'

/**
 * Dispense (spec #41, "Dispensing, giving and the invoice"; stories 41 to 53; #45): a prescription's medicine handed
 * over from a lot, in as many parts as it takes, as the actor. The dispense, its stock movement and its invoice line
 * are one transaction (RX-3, IN-3), in one order of locks: the prescription's line, the visit's invoice, the lot. The
 * database holds the rules whatever this code does: what may be dispensed and how much (vetora.not_dispensable,
 * vetora.more_than_prescribed), from which lot (vetora.lot_not_usable, vetora.stock_below_zero), and that neither the
 * movement nor the invoice line is missing (vetora.incomplete_dispense), each surfacing as the request's 409.
 */

export type DispenseOutcome =
  /** Dispensed now, or already (a retry). */
  | { status: 'dispensed' | 'existing' }
  /** No such line on this prescription, or one removed. */
  | { status: 'missing' }
  /** The medicine is controlled, which the actor may not hand over (RX-4). */
  | { status: 'controlled' }
  /** The dispense id is another dispense's: of another line, another lot or another quantity. */
  | { status: 'taken' }
  /** The visit's invoice is issued: a charge after it waits for feature 8. */
  | { status: 'invoiced' }

/** Lock a line of a prescription, the first of a dispense's locks; its product, or undefined when it is no live line of it. */
async function lockLine(prescriptionId: string, lineId: string): Promise<{ productId: string } | undefined> {
  const { db } = practiceContext()
  const [line] = await db
    .select({ productId: prescriptionLine.productId })
    .from(prescriptionLine)
    .innerJoin(prescription, eq(prescription.id, prescriptionLine.prescriptionId))
    .where(
      and(
        eq(prescriptionLine.id, lineId),
        eq(prescriptionLine.prescriptionId, prescriptionId),
        isNull(prescriptionLine.removedAt),
      ),
    )
    .for('no key update', { of: prescriptionLine })
  return line
}

/** Hand over `quantity` of a line's medicine from a lot, on the prescription's visit; the same dispense again changes nothing. */
export async function dispense(input: {
  id: string
  prescriptionId: string
  lineId: string
  lotId: string
  quantity: number
  visit: { id: string; patientId: string; clientId: string }
  /** Whether the actor may hand over a controlled medicine (the matrix's `dispenseControlled`). */
  mayDispenseControlled: boolean
}): Promise<DispenseOutcome> {
  const { db, location, actor } = practiceContext()
  const { id, lineId, lotId, quantity } = input
  const line = await lockLine(input.prescriptionId, lineId)
  if (!line) return { status: 'missing' }
  const controlled = (await productsById([line.productId])).get(line.productId)?.isControlled ?? true
  if (controlled && !input.mayDispenseControlled) return { status: 'controlled' }
  const [stored] = await db.select().from(dispenseEvent).where(eq(dispenseEvent.id, id))
  if (stored) {
    const same = stored.prescriptionLineId === lineId && stored.lotId === lotId && stored.quantity === quantity
    return { status: same ? 'existing' : 'taken' }
  }
  const draft = await lockVisitDraft(input.visit)
  if (draft.status === 'issued') return { status: 'invoiced' }
  const inserted = await db
    .insert(dispenseEvent)
    .values({ id, locationId: location.id, prescriptionLineId: lineId, lotId, quantity, dispensedBy: actor.id })
    .onConflictDoNothing({ target: dispenseEvent.id })
    .returning({ id: dispenseEvent.id })
  // The id was used for another line just now, which this line's lock does not hold back.
  if (inserted.length === 0) return { status: 'taken' }
  await takeAndCharge(draft.invoiceId, { kind: 'dispense', id }, { productId: line.productId, lotId, quantity })
  return { status: 'dispensed' }
}

/** How much of each line was dispensed so far; a line nothing was dispensed of is left out. */
export async function dispensedOf(lineIds: readonly string[]): Promise<Map<string, number>> {
  if (lineIds.length === 0) return new Map()
  const { db } = practiceContext()
  const rows = await db
    .select({ lineId: dispenseEvent.prescriptionLineId, quantity: sql<string>`sum(${dispenseEvent.quantity})` })
    .from(dispenseEvent)
    .where(inArray(dispenseEvent.prescriptionLineId, [...lineIds]))
    .groupBy(dispenseEvent.prescriptionLineId)
  return new Map(rows.map(({ lineId, quantity }) => [lineId, Number(quantity)]))
}
