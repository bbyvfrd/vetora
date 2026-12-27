import { z } from 'zod'
import { type Currency, MinorUnits } from './invoices.js'
import { PAYMENT_MAX_MINOR } from './payments.js'
import { CalendarDay, PracticePath } from './practice.js'

/**
 * Taking a delivery into stock (spec #68, "Receiving"; #70): the supplier's document with what it brought of each
 * batch, all of it saved or none.
 */

/** The places stock is kept in, of every branch. */
export const StockPlaces = z.object({
  places: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      /** The branch it is in. */
      location: z.object({ id: z.uuid(), name: z.string() }),
      /** In the branch the request acts at. */
      here: z.boolean(),
    }),
  ),
})
export type StockPlaces = z.infer<typeof StockPlaces>

/** The longest a text on a delivery's document may be. */
export const DOCUMENT_TEXT_MAX = 200
const DocumentText = z.string().trim().min(1).max(DOCUMENT_TEXT_MAX)

/** The most of one batch a delivery can bring, far above a dispense's: the clinic's first stock comes in this way too. */
export const DELIVERED_MAX = 999_999

/** What a delivery brought of one batch. */
export const DeliveryLine = z.object({
  productId: z.uuid(),
  /** The batch number as the pack has it. */
  batchNumber: DocumentText,
  /** The last day it may be used, `YYYY-MM-DD`: today at the earliest. */
  expiryOn: CalendarDay,
  /** In the product's stock unit, to a thousandth. */
  quantity: z.number().positive().max(DELIVERED_MAX).multipleOf(0.001),
  /** What all of the line cost, in minor units; null when it is not known. */
  costTotalMinor: MinorUnits.nonnegative().max(PAYMENT_MAX_MINOR).nullable(),
})
export type DeliveryLine = z.infer<typeof DeliveryLine>

/** What a delivery's costs are in: the clinic's own currency, the one there is in the pilot. */
export const DELIVERY_CURRENCY: Currency = 'AZN'

/** The most lines a delivery is saved with at once. */
export const DELIVERY_LINES_MAX = 200

/** PUT /api/p/{practiceId}/stock/receipts/{receiptId} request. */
export const NewDelivery = z
  .object({
    /** Where at the request's location it goes. */
    placeId: z.uuid(),
    /** Null for stock the clinic already had. */
    supplier: DocumentText.nullable(),
    /** The number on the supplier's document, which that supplier's next one cannot have. */
    documentNumber: DocumentText.nullable(),
    lines: z.array(DeliveryLine).min(1).max(DELIVERY_LINES_MAX),
  })
  .refine(({ supplier, documentNumber }) => supplier !== null || documentNumber === null, {
    path: ['supplier'],
    message: 'A document has a supplier',
  })
export type NewDelivery = z.infer<typeof NewDelivery>

/** The path of a delivery: its id, a UUID v7 the client generates. */
export const DeliveryPath = PracticePath.extend({ receiptId: z.uuidv7() })
export type DeliveryPath = z.infer<typeof DeliveryPath>

/** PUT /api/p/{practiceId}/stock/receipts/{receiptId} response: taken in, now or by this same request before. */
export const Delivery = z.object({ id: z.uuid(), lines: z.int().positive() })
export type Delivery = z.infer<typeof Delivery>

/** Why a line of a delivery is refused, as the 409 says it for the line's field in `errors`. */
export const DELIVERY_LINE_REFUSALS = ['unknown_product', 'expired', 'expiry_differs', 'quarantined'] as const
export type DeliveryLineRefusal = (typeof DELIVERY_LINE_REFUSALS)[number]
