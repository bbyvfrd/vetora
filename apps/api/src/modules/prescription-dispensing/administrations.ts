import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import type { MEDICINE_ROUTES, STOCK_UNITS } from '../../platform/db/domains.js'
import { practiceDayOf, staffMember } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { lockVisitDraft } from '../billing/index.js'
import { batchesById, productsById, productToGive } from '../inventory/index.js'
import {
  type CalculationView,
  calculationsInForce,
  type DoseWorking,
  type NoDose,
  sameWorking,
  saveCalculation,
} from './dose-calculations.js'
import { takeAndCharge } from './medicine-acts.js'
import { administration } from './schema.js'

/**
 * Given in the room (spec #41, "Dispensing, giving and the invoice"; stories 54 to 62; #46): a drug given to the
 * patient at a visit, or a consumable used, from a lot, as the actor. The row, its stock movement and its invoice line
 * are one transaction (RX-3, HS-3), in a dispense's order of locks: the visit, which the caller holds, its invoice, the
 * lot. The database holds the rules whatever this code does: from which lot (vetora.lot_not_usable,
 * vetora.stock_below_zero), at a visit that is not cancelled (vetora.frozen_record), and that neither the movement nor
 * the invoice line is missing (vetora.incomplete_administration), each surfacing as the request's 409. A dose worked
 * out keeps its calculation in the same transaction (#47; `dose-calculations.ts`).
 */

type Route = (typeof MEDICINE_ROUTES)[number]

/** Something given, as the visit page's table shows it. */
export type AdministrationView = {
  id: string
  productId: string
  names: { az: string | null; ru: string | null; en: string | null }
  strength: string | null
  unit: (typeof STOCK_UNITS)[number]
  /** The dose the patient received, how, and what it was worked out from, when it was; null for a consumable. */
  given: { dose: number; route: Route; calculation: CalculationView | null } | null
  quantity: number
  batch: { number: string; expiryOn: string }
  givenBy: { id: string; displayName: string }
  givenAt: Date
}

export type GiveOutcome =
  /** Given now, or already (a retry). */
  | { status: 'given' | 'existing' }
  /** No such active product, or one for retail. */
  | { status: 'no-product' }
  /** A drug needs its dose and its route, a consumable has neither. */
  | { status: 'wrong-kind' }
  /** The id is of something else given. */
  | { status: 'taken' }
  /** The visit's invoice is issued: a charge after it waits for feature 8. */
  | { status: 'invoiced' }
  | NoDose

export type GivenInput = {
  id: string
  productId: string
  lotId: string
  given: { dose: number; route: Route; calculation?: DoseWorking } | null
  quantity: number
}

/** Whether what was given before under this id is the same; undefined when nothing was. */
async function storedAs(visitId: string, input: GivenInput): Promise<'existing' | 'taken' | undefined> {
  const { db } = practiceContext()
  const [row] = await db.select().from(administration).where(eq(administration.id, input.id))
  if (!row) return undefined
  const same =
    row.encounterId === visitId &&
    row.productId === input.productId &&
    row.lotId === input.lotId &&
    row.quantity === input.quantity &&
    row.doseAmount === (input.given?.dose ?? null) &&
    row.route === (input.given?.route ?? null) &&
    sameWorking((await calculationsInForce('administrationId', [row.id])).get(row.id), input.given?.calculation)
  return same ? 'existing' : 'taken'
}

/** Record something given at a visit the caller holds against its cancel; the same again changes nothing. */
export async function give(
  visit: { id: string; patientId: string; clientId: string },
  input: GivenInput,
): Promise<GiveOutcome> {
  const { db, location, actor } = practiceContext()
  const stored = await storedAs(visit.id, input)
  if (stored) return { status: stored }
  const product = await productToGive(input.productId)
  if (!product) return { status: 'no-product' }
  if ((product.kind === 'drug') !== (input.given !== null)) return { status: 'wrong-kind' }
  const draft = await lockVisitDraft(visit)
  if (draft.status === 'issued') return { status: 'invoiced' }
  const { id, productId, lotId, quantity } = input
  const inserted = await db
    .insert(administration)
    .values({
      id,
      locationId: location.id,
      encounterId: visit.id,
      productId,
      lotId,
      doseAmount: input.given?.dose,
      route: input.given?.route,
      quantity,
      status: 'given',
      performedBy: actor.id,
    })
    .onConflictDoNothing({ target: administration.id })
    .returning({ id: administration.id })
  // The same request sent twice at once: the first held the invoice until it was done.
  if (inserted.length === 0) return { status: (await storedAs(visit.id, input)) ?? 'taken' }
  const refused = await saveCalculation({ administrationId: id }, product, input.given?.calculation)
  if (refused) return refused
  await takeAndCharge(draft.invoiceId, { kind: 'administration', id }, { productId, lotId, quantity })
  return { status: 'given' }
}

/** What was given at a visit, first to last. */
export async function visitAdministrations(visitId: string): Promise<AdministrationView[]> {
  const { db } = practiceContext()
  const rows = await db
    .select({ row: administration, givenBy: { id: staffMember.id, displayName: staffMember.displayName } })
    .from(administration)
    .innerJoin(staffMember, eq(staffMember.id, administration.performedBy))
    .where(eq(administration.encounterId, visitId))
    .orderBy(asc(administration.occurredAt), asc(administration.id))
  const products = await productsById(rows.map(({ row }) => row.productId))
  const batches = await batchesById(rows.flatMap(({ row }) => row.lotId ?? []))
  const calculations = await calculationsInForce(
    'administrationId',
    rows.map(({ row }) => row.id),
  )
  return rows.flatMap(({ row, givenBy }) => {
    // What was refused or missed is the ward's to show (slice 8).
    if (row.status !== 'given') return []
    const product = products.get(row.productId)
    const batch = batches.get(row.lotId ?? '')
    if (!product || !batch || row.quantity === null) throw new Error('what was given names no product or lot')
    return {
      id: row.id,
      productId: row.productId,
      names: product.names,
      strength: product.strength,
      unit: product.stockUnit,
      given:
        row.doseAmount !== null && row.route
          ? { dose: row.doseAmount, route: row.route, calculation: calculations.get(row.id) ?? null }
          : null,
      quantity: row.quantity,
      batch,
      givenBy,
      givenAt: row.occurredAt,
    }
  })
}

/** A drug given at the visit, by id, with the practice's day it was; undefined for a consumable, or anything else. */
export async function drugGiven(visitId: string, id: string) {
  const { db } = practiceContext()
  const [row] = await db
    .select({ productId: administration.productId, givenOn: practiceDayOf(sql`${administration.occurredAt}`) })
    .from(administration)
    .where(
      and(
        eq(administration.id, id),
        eq(administration.encounterId, visitId),
        eq(administration.status, 'given'),
        isNotNull(administration.doseAmount),
      ),
    )
  return row
}

export type GivenMedicine = Pick<AdministrationView, 'names' | 'strength' | 'batch'>

/** What was given and from which batch, by id, for whoever keeps a record of it (#91). */
export async function whatWasGiven(ids: readonly string[]): Promise<Map<string, GivenMedicine>> {
  if (ids.length === 0) return new Map()
  const { db } = practiceContext()
  const rows = await db
    .select({ id: administration.id, productId: administration.productId, lotId: administration.lotId })
    .from(administration)
    .where(inArray(administration.id, [...ids]))
  const products = await productsById(rows.map(({ productId }) => productId))
  const batches = await batchesById(rows.flatMap(({ lotId }) => lotId ?? []))
  return new Map(
    rows.flatMap(({ id, productId, lotId }) => {
      const product = products.get(productId)
      const batch = batches.get(lotId ?? '')
      return product && batch ? [[id, { names: product.names, strength: product.strength, batch }] as const] : []
    }),
  )
}

/** What the patient received of each thing given, by id; a consumable, which has no dose, is not there (#56). */
export async function dosesGiven(ids: readonly string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map()
  const { db } = practiceContext()
  const rows = await db
    .select({ id: administration.id, dose: administration.doseAmount })
    .from(administration)
    .where(inArray(administration.id, [...ids]))
  return new Map(rows.flatMap(({ id, dose }) => (dose === null ? [] : [[id, dose] as const])))
}
