import { z } from 'zod'
import { HANDLE } from '../../platform/auth/names.js'
import { type CommandSession, withCommandSession } from '../../platform/db/command-session.js'
import { CURRENCY_CODES } from '../../platform/db/domains.js'
import { violatedKeyOf } from '../../platform/db/errors.js'
import { activeStaffMember } from '../identity-access/index.js'
import { activeSchema, allOrNothing, loadInput, Refused } from './entries.js'
import { GOODS_RECEIPT_DOCUMENT_KEY, type LOT_STATUSES } from './schema.js'

/**
 * Receiving stock (spec #41, "Commands": receive-stock; stories 8 to 12; #42): one supplier's delivery from a file,
 * until feature 9's receiving screen. The rows name the staff member who received it as their actor (IN-1), and their
 * audit the command beside them (`migration:receive-stock`).
 */

/** Text on a delivery document. */
const DocumentText = z.string().trim().min(1).max(200)

/** What the delivery brought of one batch. */
const deliveryLine = z.strictObject({
  /** A name of the product, in any language. */
  product: DocumentText,
  lotNumber: DocumentText,
  expiryOn: z.iso.date(),
  /** In the product's stock unit. */
  quantity: z.number().positive(),
  /** What the whole line cost, in minor units (IN-4); null, said outright, when it is not known. */
  costTotalMinor: z.int().nonnegative().nullable(),
  currency: z.enum(CURRENCY_CODES),
})

/** The file `receive-stock` reads: one delivery. */
export const deliveryFile = z.strictObject({
  documentNumber: DocumentText,
  supplier: DocumentText,
  /** The branch and the place in it the delivery went to, by name; needed only as far as the practice has several. */
  location: DocumentText.optional(),
  stockLocation: DocumentText.optional(),
  lines: z.array(deliveryLine).min(1),
})

type Delivery = z.output<typeof deliveryFile>
type DeliveryLine = Delivery['lines'][number]

/** The arguments of a receipt, validated. */
export const receiveInput = loadInput.extend({
  /** The handle of the staff member who received the delivery. */
  receivedBy: z.string().regex(HANDLE, 'the username of the staff member who received it'),
})

type LotStatus = (typeof LOT_STATUSES)[number]

/** Why a line is refused. */
type LineProblem =
  /** No active product has this name, or two do. */
  | 'unknown-product'
  /** The batch is on the shelf with another expiry date. */
  | 'expiry-differs'
  /** The batch is quarantined. */
  | 'quarantined'

type ReceiptOutcome =
  | { status: 'received'; receiptId: string; lines: number }
  /** Everything below wrote nothing. The practice code names no active practice. */
  | { status: 'no-practice' }
  /** The handle names no active staff member of the practice. */
  | { status: 'no-staff-member' }
  /** The names given, or their absence, leave no stock location or several. */
  | { status: 'no-stock-location'; found: number }
  /** This document was received from this supplier before. */
  | { status: 'already-received' }
  /** Line `line` (counted from 0) is refused. */
  | { status: 'line-refused'; line: number; problem: LineProblem }

/**
 * Take one delivery in, all of it in one transaction or none: the receipt, and for each line its lot (made, or topped
 * up when the same batch of the product is already at that stock location), the receipt line and its movement, which
 * adds the quantity to the lot's balance (apply_stock_movement()).
 */
export async function receiveStock(options: {
  migratorUrl: string
  practiceCode: string
  receivedBy: string
  delivery: Delivery
}): Promise<ReceiptOutcome> {
  const { delivery, practiceCode } = options
  return withCommandSession({ url: options.migratorUrl, command: 'receive-stock' }, async (session) => {
    const schema = await activeSchema(session, practiceCode)
    if (!schema) return { status: 'no-practice' }
    const staffId = await activeStaffMember(session, schema, { practiceCode, handle: options.receivedBy })
    if (!staffId) return { status: 'no-staff-member' }
    return allOrNothing<ReceiptOutcome>(session, async () => {
      await session.query(`select set_config('app.actor_id', $1, true)`, [staffId])
      const place = await stockLocationOf(session, schema, delivery)
      const receiptId = await writeReceipt(session, schema, { delivery, staffId, locationId: place.locationId })
      const refuse = (line: number, problem: LineProblem) =>
        new Refused<ReceiptOutcome>({ status: 'line-refused', line, problem })
      const lines: ResolvedLine[] = []
      for (const [index, line] of delivery.lines.entries()) {
        const productId = await productNamed(session, schema, line.product)
        if (!productId) throw refuse(index, 'unknown-product')
        lines.push({ ...line, index, productId })
      }
      // Every lot is locked before the first movement, and lots and movements each go in one order: a delivery and a
      // dispense of a controlled product, or two deliveries, would otherwise wait for each other (docs/database.md).
      const inOrder = lines.toSorted(byProductAndBatch)
      const lotIds = new Map<ResolvedLine, string>()
      for (const line of inOrder) {
        const lot = await lotOf(session, schema, { line, stockLocationId: place.id, supplier: delivery.supplier })
        if (!lot.sameExpiry) throw refuse(line.index, 'expiry-differs')
        if (lot.status === 'quarantined') throw refuse(line.index, 'quarantined')
        lotIds.set(line, lot.id)
      }
      const receiptLineIds = new Map<ResolvedLine, string>()
      for (const line of lines) {
        const written = await session.query<{ id: string }>(
          `insert into ${schema}.goods_receipt_line
             (goods_receipt_id, product_id, lot_id, quantity, cost_total_minor, currency)
           values ($1, $2, $3, $4, $5, $6) returning id`,
          [receiptId, line.productId, lotIds.get(line), line.quantity, line.costTotalMinor, line.currency],
        )
        receiptLineIds.set(line, written.rows[0]?.id as string)
      }
      for (const line of inOrder) {
        await session.query(
          `insert into ${schema}.stock_movement (location_id, lot_id, quantity_delta, kind, goods_receipt_line_id)
           values ($1, $2, $3, 'receipt', $4)`,
          [place.locationId, lotIds.get(line), line.quantity, receiptLineIds.get(line)],
        )
      }
      return { status: 'received', receiptId, lines: delivery.lines.length }
    })
  })
}

/** A delivery's line with its place in the document, counted from 0, and the product it names. */
type ResolvedLine = DeliveryLine & { index: number; productId: string }

/** The order every delivery locks its lots and writes its movements in. */
function byProductAndBatch(a: ResolvedLine, b: ResolvedLine): number {
  return a.productId.localeCompare(b.productId) || a.lotNumber.localeCompare(b.lotNumber)
}

/** The one active stock location the delivery names, its names left out while there is only one to mean. */
async function stockLocationOf(
  session: CommandSession,
  schema: string,
  { location, stockLocation }: Delivery,
): Promise<{ id: string; locationId: string }> {
  const found = await session.query<{ id: string; location_id: string }>(
    `select s.id, s.location_id from ${schema}.stock_location s join ${schema}.location l on l.id = s.location_id
     where s.active and l.active
       and ($1::text is null or lower(l.name) = lower($1)) and ($2::text is null or lower(s.name) = lower($2))`,
    [location ?? null, stockLocation ?? null],
  )
  const [place] = found.rows
  if (!place || found.rows.length > 1) {
    throw new Refused<ReceiptOutcome>({ status: 'no-stock-location', found: found.rows.length })
  }
  return { id: place.id, locationId: place.location_id }
}

/** The receipt's id; a document already received from the supplier is refused by its key, so two runs at once are too. */
async function writeReceipt(
  session: CommandSession,
  schema: string,
  { delivery, staffId, locationId }: { delivery: Delivery; staffId: string; locationId: string },
): Promise<string> {
  try {
    const written = await session.query<{ id: string }>(
      `insert into ${schema}.goods_receipt (location_id, supplier, document_number, received_at, received_by)
       values ($1, $2, $3, now(), $4) returning id`,
      [locationId, delivery.supplier, delivery.documentNumber, staffId],
    )
    const id = written.rows[0]?.id
    if (!id) throw new Error('the receipt is missing after its insert')
    return id
  } catch (error) {
    if (violatedKeyOf(error) === GOODS_RECEIPT_DOCUMENT_KEY) {
      throw new Refused<ReceiptOutcome>({ status: 'already-received' })
    }
    throw error
  }
}

/** The active product with this name in any language, letter case aside; undefined for none, or for two. */
async function productNamed(session: CommandSession, schema: string, name: string): Promise<string | undefined> {
  const found = await session.query<{ id: string }>(
    `select id from ${schema}.product
     where active and lower($1) in (lower(name_az), lower(name_ru), lower(name_en))`,
    [name],
  )
  return found.rows.length === 1 ? found.rows[0]?.id : undefined
}

/**
 * The line's lot, made when the batch is new to the stock location and locked either way, so what is read of it here
 * still holds when its movement is written.
 */
async function lotOf(
  session: CommandSession,
  schema: string,
  lot: { line: ResolvedLine; stockLocationId: string; supplier: string },
): Promise<{ id: string; status: LotStatus; sameExpiry: boolean }> {
  const key = [lot.line.productId, lot.line.lotNumber, lot.stockLocationId, lot.line.expiryOn]
  await session.query(
    `insert into ${schema}.lot (product_id, lot_number, stock_location_id, expiry_on, received_at, supplier)
     values ($1, $2, $3, $4, now(), $5)
     on conflict (product_id, lot_number, stock_location_id) do nothing`,
    [...key, lot.supplier],
  )
  const found = await session.query<{ id: string; status: LotStatus; same_expiry: boolean }>(
    `select id, status, expiry_on = $4::date as same_expiry from ${schema}.lot
     where product_id = $1 and lot_number = $2 and stock_location_id = $3 for no key update`,
    key,
  )
  const row = found.rows[0]
  if (!row) throw new Error('the lot is missing after its insert')
  return { id: row.id, status: row.status, sameExpiry: row.same_expiry }
}
