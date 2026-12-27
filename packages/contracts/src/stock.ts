import { z } from 'zod'
import { StockMovementKind } from './controlled-drugs.js'
import { DAY_MS } from './days.js'
import { Descriptions } from './descriptions.js'
import { Batch, ProductKind, StockUnit } from './products.js'
import { StaffName } from './visit-parts.js'

/**
 * The stock of a branch (spec #68, "Reading"; #69): every product with what can be used of it, and one product's
 * batches and movements. Quantities are in the product's stock unit.
 */

/** The most a delivery, a move, a write off or a count can say, far above a dispense's: a clinic's whole first stock. */
export const STOCK_QUANTITY_MAX = 999_999

/** An amount of stock that comes, goes or is there, in the product's stock unit, to a thousandth. */
export const stockQuantity = z.number().positive().max(STOCK_QUANTITY_MAX).multipleOf(0.001)

/** A product as the stock pages name it. */
export const StockProduct = z.object({
  id: z.uuid(),
  names: Descriptions,
  kind: ProductKind,
  /** As the label says it, "250 mg": text for people. */
  strength: z.string().nullable(),
  unit: StockUnit,
  /** Every movement of it enters the controlled drug register (RX-4). */
  isControlled: z.boolean(),
  /** Below this it is running low; null when the clinic set none. */
  minimum: z.number().nonnegative().nullable(),
  /** In use; one no longer in use is listed while there is some left. */
  active: z.boolean(),
})
export type StockProduct = z.infer<typeof StockProduct>

/** What is on hand of a product at the request's location. */
export const OnHand = z.object({
  /** What can be used now: in batches neither expired nor set aside. */
  usable: z.number().nonnegative(),
  /** What is past its last day and still there. */
  expired: z.number().nonnegative(),
  /** The first last day among the batches that can be used, `YYYY-MM-DD`; null when there are none. */
  nearestExpiry: z.iso.date().nullable(),
})
export type OnHand = z.infer<typeof OnHand>

/** GET /api/p/{practiceId}/stock response. */
export const Stock = z.object({
  /** The practice's today, `YYYY-MM-DD`, which the expiry dates are counted from. */
  today: z.iso.date(),
  products: z.array(StockProduct.extend({ onHand: OnHand })),
})
export type Stock = z.infer<typeof Stock>

/** A batch whose last day is no further than this from today is expiring (spec #68: Reading). */
export const EXPIRING_DAYS = 90

/** Whether a batch has at most `EXPIRING_DAYS` left, or none: one that has expired too. */
export const isExpiring = (expiryOn: string, today: string): boolean =>
  (Date.parse(expiryOn) - Date.parse(today)) / DAY_MS <= EXPIRING_DAYS

/**
 * What deserves attention about a product's stock: `low` is less to use than its minimum, never without one; `out` is
 * nothing to use; `expiring` is a batch near its last day, and `expired` one past it that is still on the shelf.
 */
export function stockNeeds({ minimum, onHand }: Pick<StockProduct, 'minimum'> & { onHand: OnHand }, today: string) {
  return {
    low: minimum !== null && onHand.usable < minimum,
    out: onHand.usable === 0,
    expiring: onHand.nearestExpiry !== null && isExpiring(onHand.nearestExpiry, today),
    expired: onHand.expired > 0,
  }
}

/** The most movements a product's page is given, the newest. */
export const MOVEMENTS_SHOWN = 100

/** GET /api/p/{practiceId}/stock/products/{productId} response: one product at the request's location. */
export const ProductStock = z.object({
  today: z.iso.date(),
  product: StockProduct,
  onHand: OnHand,
  /** The batches with something in them, the first to expire first. */
  batches: z.array(
    Batch.extend({
      id: z.uuid(),
      onHand: z.number().positive(),
      /** The stock location it is kept in. */
      place: z.object({ id: z.uuid(), name: z.string() }),
      /** Set aside: neither used nor topped up. */
      quarantined: z.boolean(),
    }),
  ),
  /** What came in and what left, the newest first, `MOVEMENTS_SHOWN` at most. */
  movements: z.array(
    z.object({
      id: z.uuid(),
      kind: StockMovementKind,
      occurredAt: z.iso.datetime(),
      /** What came in is positive, what left negative. */
      quantity: z.number(),
      batch: Batch,
      /** Where the batch is kept. */
      place: z.string(),
      /** Who made it (IN-1); null when a command did without naming anyone. */
      by: StaffName.nullable(),
      /** Why, for one a person explained. */
      reason: z.string().nullable(),
      /** The delivery it came with, as far as it was recorded; null for anything but a delivery. */
      delivery: z.object({ supplier: z.string().nullable(), documentNumber: z.string().nullable() }).nullable(),
    }),
  ),
  /** Whether there are older ones. */
  more: z.boolean(),
})
export type ProductStock = z.infer<typeof ProductStock>
