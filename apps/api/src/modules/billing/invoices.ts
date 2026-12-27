import { and, asc, eq, getTableColumns, inArray, isNull, sql } from 'drizzle-orm'
import type { CurrencyCode, STOCK_UNITS } from '../../platform/db/domains.js'
import { practiceContext } from '../../platform/request-context.js'
import {
  batchesById,
  type MedicineAct,
  type PricedService,
  productForCharge,
  productsById,
  referenceTo,
  serviceForLine,
} from '../inventory/index.js'
import { type DiscountInput, grossOf, reprice } from './discounts.js'
import { invoice, invoiceLine, ledgerEntry, paymentAllocation } from './schema.js'
import { holdClientOf, release, settle, standingAllocations, standingInAll } from './settlement.js'

/**
 * A visit's invoice (spec #18, "Visit and money behaviour": the invoice; #25): the draft created with its first line
 * from the visit page, lines added from the price list, a quantity changed or a line removed while it is a draft, and
 * Issue invoice, which takes the next number and writes the client's charge; and the line of a medicine dispensed
 * (#45) or given in the room (#46), on the visit's draft, made when there is none. Everything runs in the request's
 * transaction (practiceContext()). Billing never reads clinical internals (BL-2): the visit, patient and client ids
 * are stored as given. The database holds the rules whatever this code does: a line's snapshot fixed at insert, the
 * freeze of an issued invoice and its lines (vetora.frozen_record), and the charge equal to the live lines at commit
 * (vetora.incomplete_invoice), and the line of a dispense or of what was given kept as it is (vetora.incomplete_dispense,
 * vetora.incomplete_administration), each surfacing as the request's 409.
 */

/** The live statuses: a visit has at most one invoice in them (`invoice_encounter_live_idx`). */
const LIVE = ['draft', 'issued'] as const

/** The kinds of line written so far. */
type ShownKind = 'service' | MedicineAct['kind']

/** A discount as the card shows it: the percentage it was given as, if it was one, and what it takes off now. */
export type GivenDiscount = { percent: number | null; amountMinor: bigint; reason: string }

/** An invoice as the card shows it: its live lines, and its totals worked out from them. */
export type InvoiceView = {
  id: string
  status: 'draft' | 'issued' | 'void'
  version: number
  number: string | null
  issuedAt: Date | null
  visitId: string | null
  patientId: string | null
  clientId: string | null
  currency: CurrencyCode
  lines: {
    id: string
    kind: ShownKind
    serviceId: string | null
    description: { az: string | null; ru: string | null; en: string | null }
    quantity: number
    /** What a medicine is counted in, and the batch it came from; null for a service. */
    unit: (typeof STOCK_UNITS)[number] | null
    batch: { number: string; expiryOn: string } | null
    /** What took it from stock: assert_dispense() or assert_administration() refuses a change to its line. */
    actId: string | null
    unitPriceMinor: bigint
    grossMinor: bigint
    /** Its own; null while the whole invoice has one. */
    discount: GivenDiscount | null
    totalMinor: bigint
  }[]
  subtotalMinor: bigint
  /** The whole invoice's. */
  discount: GivenDiscount | null
  totalMinor: bigint
  paidMinor: bigint
  remainderMinor: bigint
  /** The invoice it corrects, and why (#63). */
  replaces: { id: string; number: string; reason: string } | null
}

/** How a change against a version ended: the invoice as it now stands, a stale version, or no such invoice. */
export type InvoiceChange = { status: 'changed'; invoice: InvoiceView } | { status: 'stale' } | { status: 'missing' }

export type DiscountOutcome =
  | InvoiceChange
  /** The whole invoice has a discount, so a line has none of its own (ADR 0012). */
  | { status: 'whole-discounted' }

export type LineOutcome =
  | InvoiceChange
  /** The line is already on this invoice (a retry): the invoice as it stands. */
  | { status: 'existing'; invoice: InvoiceView }
  /** The line id names a line of another invoice. */
  | { status: 'taken' }
  /** No such service on the price list, or one no longer active. */
  | { status: 'no-service' }

export type CreateOutcome =
  | { status: 'created' | 'existing'; invoice: InvoiceView }
  /** The invoice id names another visit's invoice. */
  | { status: 'taken' }
  /** The visit already has a live invoice under another id. */
  | { status: 'visit-invoiced' }
  | { status: 'no-service' }

/** The invoice by id with its live lines and totals; undefined when there is none, or it was discarded. */
export async function readInvoice(id: string): Promise<InvoiceView | undefined> {
  const { db } = practiceContext()
  const [row] = await db.select().from(invoice).where(eq(invoice.id, id))
  if (!row || row.status === 'discarded') return undefined
  const lines = await db
    .select({ ...getTableColumns(invoiceLine), gross: grossOf })
    .from(invoiceLine)
    .where(and(eq(invoiceLine.invoiceId, id), isNull(invoiceLine.removedAt)))
    .orderBy(asc(invoiceLine.sort), asc(invoiceLine.id))
  const totalMinor = lines.reduce((sum, line) => sum + line.totalMinor, 0n)
  const subtotalMinor = lines.reduce((sum, line) => sum + BigInt(line.gross), 0n)
  const whole = row.discountReason
  const products = await productsById(lines.flatMap((line) => line.productId ?? []))
  const batches = await batchesById(lines.flatMap((line) => line.lotId ?? []))
  const paidMinor = await allocatedTo(id)
  return {
    id: row.id,
    status: row.status,
    version: row.version,
    number: row.number,
    issuedAt: row.issuedAt,
    visitId: row.encounterId,
    patientId: row.patientId,
    clientId: row.clientId,
    currency: row.currency,
    lines: lines.map((line) => ({
      id: line.id,
      kind: kindShown(line.kind),
      serviceId: line.serviceId,
      description: { az: line.descriptionAz, ru: line.descriptionRu, en: line.descriptionEn },
      quantity: line.quantity,
      unit: products.get(line.productId ?? '')?.stockUnit ?? null,
      batch: batches.get(line.lotId ?? '') ?? null,
      actId: line.dispenseEventId ?? line.administrationId,
      unitPriceMinor: line.unitPriceMinor,
      grossMinor: BigInt(line.gross),
      discount:
        whole === null && line.discountReason !== null
          ? { percent: line.discountPercent, amountMinor: line.discountMinor, reason: line.discountReason }
          : null,
      totalMinor: line.totalMinor,
    })),
    subtotalMinor,
    discount:
      whole === null ? null : { percent: row.discountPercent, amountMinor: subtotalMinor - totalMinor, reason: whole },
    totalMinor,
    paidMinor,
    remainderMinor: totalMinor - paidMinor,
    replaces: await voidBehind(id),
  }
}

/** The void invoice another took the place of, with why (invoice_void_check: it has both, and it was issued). */
async function voidBehind(id: string): Promise<InvoiceView['replaces']> {
  const { db } = practiceContext()
  const [row] = await db
    .select({ id: invoice.id, number: invoice.number, reason: invoice.voidReason })
    .from(invoice)
    .where(eq(invoice.replacedByInvoiceId, id))
  if (!row) return null
  if (row.number === null || row.reason === null) throw new Error('a void invoice without its number or its reason')
  return { id: row.id, number: row.number, reason: row.reason }
}

/** A line of a kind nothing writes yet would need its own words on the card. */
function kindShown(kind: (typeof invoiceLine.$inferSelect)['kind']): ShownKind {
  if (kind !== 'service' && kind !== 'dispense' && kind !== 'administration')
    throw new Error(`an invoice line of a kind nothing writes: ${kind}`)
  return kind
}

/** What payments paid of an invoice: its allocations added up (#26). */
async function allocatedTo(invoiceId: string): Promise<bigint> {
  const { db } = practiceContext()
  const [row] = await db
    .select({ minor: sql<string>`coalesce(sum(${paymentAllocation.amountMinor}), 0)` })
    .from(paymentAllocation)
    .where(eq(paymentAllocation.invoiceId, invoiceId))
  return BigInt(row?.minor ?? '0')
}

/** The invoice just written; the key holds it, so its absence is a fault. */
export async function written(id: string): Promise<InvoiceView> {
  const view = await readInvoice(id)
  if (!view) throw new Error('an invoice just written is not there')
  return view
}

/** After the invoice's other lines, the removed ones counted. */
const nextSort = (invoiceId: string) =>
  sql`(select coalesce(max(${invoiceLine.sort}), 0) + 1 from ${invoiceLine} where ${invoiceLine.invoiceId} = ${invoiceId})`

/**
 * What is charged for as it stands now, snapshotted on its line (spec 0002, "Value sourcing": Add an invoice line): its
 * three names, its price, and the total, the quantity times the price, rounded half up in the database's numeric
 * arithmetic, so the line's check and the line agree to the minor unit.
 */
const charged = (priced: Pick<PricedService, 'names' | 'priceMinor'>, quantity: number) => ({
  descriptionAz: priced.names.az,
  descriptionRu: priced.names.ru,
  descriptionEn: priced.names.en,
  quantity,
  unitPriceMinor: priced.priceMinor,
  totalMinor: sql`round(${quantity}::numeric * ${priced.priceMinor})`,
})

/**
 * Write a service line (spec 0002, "Value sourcing": Add an invoice line), placed after the invoice's other lines. False
 * when the id is already a line (of this invoice or another).
 */
async function insertLine(invoiceId: string, line: { id: string; quantity: number }, priced: PricedService) {
  const { db } = practiceContext()
  const inserted = await db
    .insert(invoiceLine)
    .values({
      id: line.id,
      invoiceId,
      kind: 'service',
      serviceId: priced.id,
      ...charged(priced, line.quantity),
      sort: nextSort(invoiceId),
    })
    .onConflictDoNothing({ target: invoiceLine.id })
    .returning({ id: invoiceLine.id })
  return inserted.length > 0
}

/** Which invoice a line id already belongs to, if any. */
async function invoiceOfLine(lineId: string): Promise<string | undefined> {
  const { db } = practiceContext()
  const [row] = await db
    .select({ invoiceId: invoiceLine.invoiceId })
    .from(invoiceLine)
    .where(eq(invoiceLine.id, lineId))
  return row?.invoiceId
}

/**
 * Create a visit's draft invoice with its first line (spec #18: "the draft invoice is created with its first line
 * from the visit page"), at the request's location, in its first service's currency (AZN, the one the money domain
 * allows; a line of another currency waits for a second one). The same id again for the same visit
 * changes nothing and answers the invoice as it stands.
 */
export async function createInvoice(input: {
  id: string
  visitId: string
  patientId: string
  clientId: string
  line: { id: string; serviceId: string; quantity: number }
}): Promise<CreateOutcome> {
  const { db, location } = practiceContext()
  const [stored] = await db.select({ visitId: invoice.encounterId }).from(invoice).where(eq(invoice.id, input.id))
  if (stored) {
    if (stored.visitId !== input.visitId) return { status: 'taken' }
    const view = await readInvoice(input.id)
    // A retry of a create whose invoice the visit's cancel since discarded: it reads as another visit's.
    return view ? { status: 'existing', invoice: view } : { status: 'taken' }
  }
  const priced = await serviceForLine(input.line.serviceId)
  if (!priced) return { status: 'no-service' }
  // No target: the id, or the visit's one live invoice (a draft made beside this one by another tab), refuses it.
  const created = await db
    .insert(invoice)
    .values({
      id: input.id,
      locationId: location.id,
      encounterId: input.visitId,
      patientId: input.patientId,
      clientId: input.clientId,
      currency: priced.currency,
    })
    .onConflictDoNothing()
    .returning({ id: invoice.id })
  if (created.length === 0) {
    const [raced] = await db.select({ visitId: invoice.encounterId }).from(invoice).where(eq(invoice.id, input.id))
    if (!raced) return { status: 'visit-invoiced' }
    return raced.visitId === input.visitId
      ? { status: 'existing', invoice: await written(input.id) }
      : { status: 'taken' }
  }
  if (!(await insertLine(input.id, input.line, priced))) return { status: 'taken' }
  return { status: 'created', invoice: await written(input.id) }
}

/**
 * Lock an invoice for a change against the version the person read (lock_parent()'s rule: the parent first, then its
 * lines): undefined when it may go ahead, else why not. A discarded invoice reads as gone; an issued one goes ahead,
 * and the database's freeze then refuses the change.
 */
async function lockForChange(id: string, version: number): Promise<InvoiceChange | undefined> {
  const { db } = practiceContext()
  const [row] = await db
    .select({ status: invoice.status, version: invoice.version })
    .from(invoice)
    .where(eq(invoice.id, id))
    .for('update')
  if (!row || row.status === 'discarded' || row.status === 'void') return { status: 'missing' }
  if (row.version !== version) return { status: 'stale' }
  return undefined
}

/** After a change to the lines or a discount: the invoice as it now stands. */
async function changedTo(id: string): Promise<InvoiceChange> {
  await linesChanged(id)
  return { status: 'changed', invoice: await written(id) }
}

/**
 * A change to the lines works the discounts out again and moves the invoice's version on, so the next change is made
 * against what it changed.
 */
async function linesChanged(id: string): Promise<void> {
  const { db } = practiceContext()
  await reprice(id)
  await db.update(invoice).set({ updatedAt: sql`now()` }).where(eq(invoice.id, id))
}

/**
 * Add a service line to a draft invoice (story 57) against its version. The same line id again on this invoice
 * changes nothing, whatever the version, and answers the invoice as it stands.
 */
export async function addLine(
  invoiceId: string,
  version: number,
  line: { id: string; serviceId: string; quantity: number },
): Promise<LineOutcome> {
  const owner = await invoiceOfLine(line.id)
  if (owner !== undefined) {
    const view = owner === invoiceId ? await readInvoice(invoiceId) : undefined
    return view ? { status: 'existing', invoice: view } : { status: 'taken' }
  }
  const refused = await lockForChange(invoiceId, version)
  if (refused) return refused
  const priced = await serviceForLine(line.serviceId)
  if (!priced) return { status: 'no-service' }
  if (!(await insertLine(invoiceId, line, priced))) return { status: 'taken' }
  return changedTo(invoiceId)
}

/**
 * The visit's draft invoice, locked, for a medicine to be charged on (spec #41, "Dispensing, giving and the invoice"):
 * made when the visit has none. `issued` when its invoice is: it is corrected first (#63).
 */
export async function lockVisitDraft(visit: {
  id: string
  patientId: string
  clientId: string
}): Promise<{ status: 'draft'; invoiceId: string } | { status: 'issued' }> {
  const { db, location } = practiceContext()
  for (;;) {
    // Nothing is written when the visit has a live invoice, one another request is making just now included.
    await db
      .insert(invoice)
      .values({ locationId: location.id, encounterId: visit.id, patientId: visit.patientId, clientId: visit.clientId })
      .onConflictDoNothing()
    const row = await lockLive(visit.id)
    if (row) return row.status === 'draft' ? { status: 'draft', invoiceId: row.id } : { status: 'issued' }
    // The live invoice that held the insert back was discarded before it was locked (Cancel visit): the next makes one.
  }
}

/**
 * Charge a medicine dispensed or given on the draft lockVisitDraft() locked (spec 0002, "Value sourcing": Add an invoice line): the
 * product's three names, with its strength, and its price per stock unit now, at the quantity taken from stock. The invoice's version
 * moves on, so a change made beside it is made again against what it now holds.
 */
export async function addMedicineLine(
  invoiceId: string,
  act: MedicineAct,
  taken: { productId: string; lotId: string; quantity: number },
): Promise<void> {
  const { db } = practiceContext()
  const priced = await productForCharge(taken.productId)
  // The key holds the product, which is never deleted (IN-6).
  if (!priced) throw new Error('a product taken from stock is not there')
  await db.insert(invoiceLine).values({
    invoiceId,
    kind: act.kind,
    ...referenceTo(act),
    productId: priced.id,
    lotId: taken.lotId,
    ...charged(priced, taken.quantity),
    sort: nextSort(invoiceId),
  })
  await linesChanged(invoiceId)
}

/**
 * Change a draft line's quantity (story 58), its total and its discount worked out again from the unit price it
 * snapshotted; `missing` also when the line is not a live line of this invoice.
 */
export async function setQuantity(
  invoiceId: string,
  version: number,
  lineId: string,
  quantity: number,
): Promise<InvoiceChange> {
  const { db } = practiceContext()
  const refused = await lockForChange(invoiceId, version)
  if (refused) return refused
  const changed = await db
    .update(invoiceLine)
    // In full, as its checks ask of every statement; reprice() then takes the discount off.
    .set({ quantity, discountMinor: 0n, totalMinor: sql`round(${quantity}::numeric * ${invoiceLine.unitPriceMinor})` })
    .where(and(eq(invoiceLine.id, lineId), eq(invoiceLine.invoiceId, invoiceId), isNull(invoiceLine.removedAt)))
    .returning({ id: invoiceLine.id })
  if (changed.length === 0) return { status: 'missing' }
  return changedTo(invoiceId)
}

/** Remove a mistaken line from a draft invoice (story 58); it stays in the table, left out of every total. */
export async function removeLine(invoiceId: string, version: number, lineId: string): Promise<InvoiceChange> {
  const { db } = practiceContext()
  const refused = await lockForChange(invoiceId, version)
  if (refused) return refused
  const removed = await db
    .update(invoiceLine)
    .set({ removedAt: sql`now()` })
    .where(and(eq(invoiceLine.id, lineId), eq(invoiceLine.invoiceId, invoiceId), isNull(invoiceLine.removedAt)))
    .returning({ id: invoiceLine.id })
  if (removed.length === 0) return { status: 'missing' }
  return changedTo(invoiceId)
}

/**
 * What a discount is kept as, on an invoice or a line of `grossMinor`: its size and its reason, or none of them to take
 * it away. An amount above what it is given on is held to it (ADR 0012).
 */
const kept = (discount: DiscountInput | null, grossMinor: bigint) => {
  if (!discount) return { percent: null, amountMinor: null, reason: null }
  const { reason } = discount
  if (discount.type === 'percent') return { percent: discount.percent, amountMinor: null, reason }
  // On what comes to nothing yet, a free line or no line at all, the amount stays as given: a discount is above zero.
  const above = grossMinor > 0n && discount.amountMinor > grossMinor
  return { percent: null, amountMinor: above ? grossMinor : discount.amountMinor, reason }
}

/**
 * Give a draft line a discount, or take it away (#60; spec 0002, "Value sourcing": Give a discount).
 * Refused while the whole invoice has one.
 */
export async function setLineDiscount(
  invoiceId: string,
  version: number,
  lineId: string,
  discount: DiscountInput | null,
): Promise<DiscountOutcome> {
  const { db } = practiceContext()
  const refused = await lockForChange(invoiceId, version)
  if (refused) return refused
  const [whole] = await db.select({ reason: invoice.discountReason }).from(invoice).where(eq(invoice.id, invoiceId))
  if (whole?.reason) return { status: 'whole-discounted' }
  const line = and(eq(invoiceLine.id, lineId), eq(invoiceLine.invoiceId, invoiceId), isNull(invoiceLine.removedAt))
  const [stored] = await db.select({ gross: grossOf }).from(invoiceLine).where(line)
  if (!stored) return { status: 'missing' }
  const { percent, amountMinor, reason } = kept(discount, BigInt(stored.gross))
  await db
    .update(invoiceLine)
    // In full until reprice() takes the discount off.
    .set({
      discountPercent: percent,
      discountGivenMinor: amountMinor,
      discountReason: reason,
      discountMinor: 0n,
      totalMinor: grossOf,
    })
    .where(line)
  return changedTo(invoiceId)
}

/**
 * Give the whole draft invoice a discount in place of any its lines have, or take it away, which leaves them none
 * (#60, ADR 0012).
 */
export async function setInvoiceDiscount(
  invoiceId: string,
  version: number,
  discount: DiscountInput | null,
): Promise<InvoiceChange> {
  const { db } = practiceContext()
  const refused = await lockForChange(invoiceId, version)
  if (refused) return refused
  const { subtotalMinor } = await written(invoiceId)
  const { percent, amountMinor, reason } = kept(discount, subtotalMinor)
  await db
    .update(invoice)
    .set({ discountPercent: percent, discountMinor: amountMinor, discountReason: reason })
    .where(eq(invoice.id, invoiceId))
  await db
    .update(invoiceLine)
    .set({
      discountPercent: null,
      discountGivenMinor: null,
      discountReason: null,
      discountMinor: 0n,
      totalMinor: grossOf,
    })
    .where(and(eq(invoiceLine.invoiceId, invoiceId), isNull(invoiceLine.removedAt)))
  return changedTo(invoiceId)
}

/**
 * Issue an invoice (story 59; spec 0002, "Value sourcing": Issue an invoice) against its version, in the request's
 * transaction: the invoice locked, the next gapless number and the moment set at once, then the client's charge equal
 * to its live lines' total (BL-6). An invoice already issued is the freeze's refusal; one with no live line is the
 * deferred check's at commit (vetora.incomplete_invoice), which also gives the number back.
 */
export async function issueInvoice(id: string, version: number): Promise<InvoiceChange> {
  await holdClientOf(id)
  const refused = await lockForChange(id, version)
  if (refused) return refused
  await issueLocked(id)
  return { status: 'changed', invoice: await written(id) }
}

/**
 * Issue a draft invoice the caller has locked, after holding its client: its number and moment, the client's charge, and
 * what they paid ahead, which settles it (#61). For Issue invoice, and Take payment on a draft.
 */
export async function issueLocked(id: string): Promise<void> {
  const { db } = practiceContext()
  const [issued] = await db
    .update(invoice)
    .set({ status: 'issued', number: sql`next_invoice_number()`, issuedAt: sql`now()` })
    .where(eq(invoice.id, id))
    .returning({ clientId: invoice.clientId, currency: invoice.currency })
  if (!issued) throw new Error('the locked invoice was not updated')
  const [charged] = await db
    .select({ minor: sql<string>`coalesce(sum(${invoiceLine.totalMinor}), 0)` })
    .from(invoiceLine)
    .where(and(eq(invoiceLine.invoiceId, id), isNull(invoiceLine.removedAt)))
  const totalMinor = BigInt(charged?.minor ?? '0')
  await db.insert(ledgerEntry).values({
    clientId: issued.clientId,
    kind: 'charge',
    amountMinor: totalMinor,
    currency: issued.currency,
    invoiceId: id,
  })
  if (!issued.clientId) return
  // A correction that came out cheaper than what was already paid of it gives the rest back to the client (#63).
  const paid = await standingAllocations({ invoiceId: id })
  await release(paid, standingInAll(paid) - totalMinor)
  await settle(issued.clientId, id)
}

/** The visit's live invoice, draft or issued; null when it has none. */
export async function visitInvoice(visitId: string): Promise<InvoiceView | null> {
  const { db } = practiceContext()
  const [row] = await db
    .select({ id: invoice.id })
    .from(invoice)
    .where(and(eq(invoice.encounterId, visitId), inArray(invoice.status, LIVE)))
  return row ? ((await readInvoice(row.id)) ?? null) : null
}

/** An invoice as Visits today shows it (story 69): a draft, or issued and unpaid, partly paid or paid. */
export type InvoiceState = 'draft' | 'unpaid' | 'partly_paid' | 'paid'

/**
 * The invoice state of each visit (spec #18, "Read models": Visits today): a draft, or once issued what its payments'
 * allocations (#26) cover of its live lines' total; a visit missing from the map has none. An issued invoice whose
 * total is zero owes nothing, so it reads as paid.
 */
export async function invoiceStates(visitIds: readonly string[]): Promise<Map<string, InvoiceState>> {
  if (visitIds.length === 0) return new Map()
  const { db } = practiceContext()
  const rows = await db
    .select({
      visitId: invoice.encounterId,
      status: invoice.status,
      total: sql<string>`(select coalesce(sum(${invoiceLine.totalMinor}), 0) from ${invoiceLine}
        where ${invoiceLine.invoiceId} = ${invoice.id} and ${invoiceLine.removedAt} is null)`,
      paid: sql<string>`(select coalesce(sum(${paymentAllocation.amountMinor}), 0) from ${paymentAllocation}
        where ${paymentAllocation.invoiceId} = ${invoice.id})`,
    })
    .from(invoice)
    .where(and(inArray(invoice.encounterId, [...visitIds]), inArray(invoice.status, LIVE)))
  return new Map(
    rows.flatMap(({ visitId, status, total, paid }) =>
      visitId ? [[visitId, status === 'draft' ? 'draft' : paymentState(BigInt(total), BigInt(paid))] as const] : [],
    ),
  )
}

/** An issued invoice's state from its total and what was paid of it. */
function paymentState(totalMinor: bigint, paidMinor: bigint): InvoiceState {
  if (paidMinor >= totalMinor) return 'paid'
  return paidMinor === 0n ? 'unpaid' : 'partly_paid'
}

/** The visit's live invoice, locked; undefined when it has none. */
async function lockLive(visitId: string) {
  const { db } = practiceContext()
  const [row] = await db
    .select({ id: invoice.id, status: invoice.status })
    .from(invoice)
    .where(and(eq(invoice.encounterId, visitId), inArray(invoice.status, LIVE)))
    .for('update')
  return row
}

/**
 * Cancel visit's question to billing (spec #18: "the clinical record module asks billing, through its public interface,
 * to discard the visit's draft invoice; billing refuses when that invoice is issued"): the visit's live invoice locked,
 * then a draft discarded with its lines, an issued one, or the draft that corrects one (#63), left as it is and refused.
 */
export async function discardVisitInvoice(visitId: string): Promise<'none' | 'discarded' | 'issued'> {
  const { db } = practiceContext()
  const row = await lockLive(visitId)
  if (!row) return 'none'
  // A correction's draft stands for an invoice that was issued (ADR 0012: a void one always has its replacement).
  if (row.status !== 'draft' || (await voidBehind(row.id))) return 'issued'
  await db.update(invoice).set({ status: 'discarded' }).where(eq(invoice.id, row.id))
  return 'discarded'
}
