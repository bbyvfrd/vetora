import { sql } from 'drizzle-orm'
import type { CurrencyCode } from '../../platform/db/domains.js'
import { violatedKeyOf } from '../../platform/db/errors.js'
import type { Run } from '../../platform/db/run.js'
import { Refused } from './entries.js'
import { GOODS_RECEIPT_DOCUMENT_KEY, type LOT_STATUSES } from './schema.js'

/**
 * Taking one delivery in, shared by the receiving screen (receive.ts, #70) and the `receive-stock` command
 * (receipts.ts, #42) so the two cannot differ: the receipt, and for each line its lot (made, or topped up when the same
 * batch of the product is already at that stock location), the receipt line and its movement, which adds the
 * quantity to the lot's balance (apply_stock_movement()). It runs in the caller's transaction, which a refusal rolls back.
 */

export type DeliveryLine = {
  productId: string
  lotNumber: string
  /** `YYYY-MM-DD`. */
  expiryOn: string
  /** In the product's stock unit. */
  quantity: number
  /** What the whole line cost, in minor units (IN-4); null when it is not known. */
  costTotalMinor: bigint | null
  currency: CurrencyCode
}

export type Delivery = {
  id: string
  place: { id: string; locationId: string }
  supplier: string | null
  documentNumber: string | null
  receivedBy: string
  lines: DeliveryLine[]
}

type LotStatus = (typeof LOT_STATUSES)[number]

/** Why a line's batch is refused: it is there with another expiry date, or set aside. */
export type BatchProblem = 'expiry-differs' | 'quarantined'

export type DeliveryRefusal =
  /** This document was received from this supplier before. */
  | { status: 'already-received' }
  /** Line `line` (counted from 0) is refused. */
  | { status: 'line-refused'; line: number; problem: BatchProblem }

/** A delivery with the id is there already: only for a caller who was given the id, not one who made it just now. */
export type KnownId = { status: 'known-id' }

/** Write the delivery, or throw `Refused<DeliveryRefusal | KnownId>`. */
export async function writeDelivery(run: Run, delivery: Delivery): Promise<void> {
  await writeReceipt(run, delivery)
  // Every lot is locked before the first movement, and lots and movements each go in one order: a delivery and a
  // dispense of a controlled product, or two deliveries, would otherwise wait for each other (docs/database.md).
  const inOrder = delivery.lines.map((line, index) => ({ ...line, index })).toSorted(byProductAndBatch)
  const lotIds = new Map<number, string>()
  for (const line of inOrder) {
    const lot = await lotOf(run, line, delivery)
    const problem: BatchProblem | undefined = !lot.same_expiry
      ? 'expiry-differs'
      : lot.status === 'quarantined'
        ? 'quarantined'
        : undefined
    if (problem) throw new Refused<DeliveryRefusal>({ status: 'line-refused', line: line.index, problem })
    lotIds.set(line.index, lot.id)
  }
  const receiptLineIds: string[] = []
  for (const [index, line] of delivery.lines.entries()) {
    const [written] = await run<{ id: string }>(sql`
      insert into goods_receipt_line (goods_receipt_id, product_id, lot_id, quantity, cost_total_minor, currency)
      values (${delivery.id}, ${line.productId}, ${lotIds.get(index)}, ${line.quantity},
              ${line.costTotalMinor?.toString() ?? null}, ${line.currency})
      returning id`)
    receiptLineIds.push(written?.id as string)
  }
  for (const { index, quantity } of inOrder) {
    await run(sql`
      insert into stock_movement (location_id, lot_id, quantity_delta, kind, goods_receipt_line_id)
      values (${delivery.place.locationId}, ${lotIds.get(index)}, ${quantity}, 'receipt', ${receiptLineIds[index]})`)
  }
}

/** The order every delivery locks its lots and writes its movements in. */
const byProductAndBatch = (a: DeliveryLine, b: DeliveryLine): number =>
  a.productId.localeCompare(b.productId) || a.lotNumber.localeCompare(b.lotNumber)

/** The receipt; an id or a supplier's document that is there already is refused by its key, so two at once are too. */
async function writeReceipt(run: Run, { id, place, supplier, documentNumber, receivedBy }: Delivery): Promise<void> {
  try {
    const [written] = await run(sql`
      insert into goods_receipt (id, location_id, supplier, document_number, received_at, received_by)
      values (${id}, ${place.locationId}, ${supplier}, ${documentNumber}, now(), ${receivedBy})
      on conflict (id) do nothing returning id`)
    if (!written) throw new Refused<KnownId>({ status: 'known-id' })
  } catch (error) {
    if (violatedKeyOf(error) !== GOODS_RECEIPT_DOCUMENT_KEY) throw error
    throw new Refused<DeliveryRefusal>({ status: 'already-received' })
  }
}

/**
 * The line's lot, made when the batch is new to the stock location and locked either way, so what is read of it here
 * still holds when its movement is written.
 */
async function lotOf(run: Run, { productId, lotNumber, expiryOn }: DeliveryLine, { place, supplier }: Delivery) {
  await run(sql`
    insert into lot (product_id, lot_number, stock_location_id, expiry_on, received_at, supplier)
    values (${productId}, ${lotNumber}, ${place.id}, ${expiryOn}, now(), ${supplier})
    on conflict (product_id, lot_number, stock_location_id) do nothing`)
  const [row] = await run<{ id: string; status: LotStatus; same_expiry: boolean }>(sql`
    select id, status, expiry_on = ${expiryOn}::date as same_expiry from lot
    where product_id = ${productId} and lot_number = ${lotNumber} and stock_location_id = ${place.id}
    for no key update`)
  if (!row) throw new Error('the lot is missing after its insert')
  return row
}
