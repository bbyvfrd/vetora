import { z } from 'zod'
import { PracticePath } from './practice.js'
import { Batch } from './products.js'
import { STOCK_QUANTITY_MAX, StockProduct, stockQuantity } from './stock.js'
import { StaffName } from './visit-parts.js'

/**
 * Keeping the stock right (spec #68; ADR 0013): the places it is kept in, moving part of a batch to another, writing
 * off what broke, expired or was lost (#71), and counting a place while the clinic goes on working (#72).
 */

/** What a stock location is. */
export const STOCK_LOCATION_KINDS = ['cabinet', 'fridge', 'counter', 'store', 'bag'] as const
export const StockLocationKind = z.enum(STOCK_LOCATION_KINDS)
export type StockLocationKind = z.infer<typeof StockLocationKind>

/** The longest a place's name may be. */
export const PLACE_NAME_MAX = 100

/** PUT /api/p/{practiceId}/stock/places/{placeId} request: a new place of the request's location, or its new name. */
export const NewStockPlace = z.object({
  name: z.string().trim().min(1).max(PLACE_NAME_MAX),
  kind: StockLocationKind,
})
export type NewStockPlace = z.infer<typeof NewStockPlace>

/** The path of a place: a new one's id is a UUID v7 the client generates. */
export const StockPlacePath = PracticePath.extend({ placeId: z.uuidv7() })
export type StockPlacePath = z.infer<typeof StockPlacePath>

/** GET /api/p/{practiceId}/stock/places response: the places stock is kept in, of every branch. */
export const StockPlaces = z.object({
  places: z.array(
    NewStockPlace.extend({
      id: z.uuid(),
      /** The branch it is in. */
      location: z.object({ id: z.uuid(), name: z.string() }),
      /** In the branch the request acts at. */
      here: z.boolean(),
      /** The count of it that is open; null when none is. */
      openCountId: z.uuid().nullable(),
    }),
  ),
})
export type StockPlaces = z.infer<typeof StockPlaces>

/** The longest a reason may be. */
export const STOCK_REASON_MAX = 500
/** Why stock was corrected, which every correction says. */
const Reason = z.string().trim().min(1).max(STOCK_REASON_MAX)

const LotPath = PracticePath.extend({ lotId: z.uuid() })

/** The path of a write off: its movement's id, a UUID v7 the client generates. */
export const WriteOffPath = LotPath.extend({ movementId: z.uuidv7() })
export type WriteOffPath = z.infer<typeof WriteOffPath>

/** PUT /api/p/{practiceId}/stock/lots/{lotId}/write-offs/{movementId} request. */
export const NewWriteOff = z.object({ quantity: stockQuantity, reason: Reason })
export type NewWriteOff = z.infer<typeof NewWriteOff>

/** The path of a transfer: its id, a UUID v7 the client generates. */
export const TransferPath = LotPath.extend({ transferId: z.uuidv7() })
export type TransferPath = z.infer<typeof TransferPath>

/** PUT /api/p/{practiceId}/stock/lots/{lotId}/transfers/{transferId} request: how much of the batch goes where. */
export const NewTransfer = z.object({
  /** The place it goes to, of this branch or another. */
  placeId: z.uuid(),
  quantity: stockQuantity,
})
export type NewTransfer = z.infer<typeof NewTransfer>

/** What a place, a write off, a transfer or a count answers once it is saved, now or by the same request before. */
export const StockSaved = z.object({ id: z.uuid() })
export type StockSaved = z.infer<typeof StockSaved>

/** Why stock cannot be moved or written off, as the 409 says it for the field in `errors`. */
export const STOCK_CHANGE_REFUSALS = [
  'more_than_on_hand',
  'no_place',
  'same_place',
  'quarantined',
  'expiry_differs',
] as const
export type StockChangeRefusal = (typeof STOCK_CHANGE_REFUSALS)[number]

/** The path of a count: its id, a UUID v7 the client generates. */
export const StockCountPath = PracticePath.extend({ countId: z.uuidv7() })
export type StockCountPath = z.infer<typeof StockCountPath>

/** PUT /api/p/{practiceId}/stock/counts/{countId} request: the place to count. */
export const NewStockCount = z.object({ placeId: z.uuid() })
export type NewStockCount = z.infer<typeof NewStockCount>

/** The path of what was counted of one batch. */
export const StockCountLinePath = StockCountPath.extend({ lotId: z.uuid() })
export type StockCountLinePath = z.infer<typeof StockCountLinePath>

/** PUT /api/p/{practiceId}/stock/counts/{countId}/lines/{lotId} request. */
export const Counted = z.object({
  /** What is on the shelf, in the product's stock unit; null takes a number back. */
  counted: z.number().nonnegative().max(STOCK_QUANTITY_MAX).multipleOf(0.001).nullable(),
})
export type Counted = z.infer<typeof Counted>

/** One batch of a count. */
export const StockCountLine = z.object({
  lotId: z.uuid(),
  product: StockProduct.pick({ id: true, names: true, strength: true, unit: true }),
  batch: Batch,
  /** Set aside: counted like any other. */
  quarantined: z.boolean(),
  /** What it holds now. */
  onHand: z.number().nonnegative(),
  /** What it held when it was counted, which the difference is taken from (ADR 0013); null until it is. */
  expected: z.number().nullable(),
  counted: z.number().nonnegative().nullable(),
})
export type StockCountLine = z.infer<typeof StockCountLine>

/** GET /api/p/{practiceId}/stock/counts/{countId} response. */
export const StockCount = z.object({
  id: z.uuid(),
  place: z.object({ id: z.uuid(), name: z.string() }),
  openedBy: StaffName,
  openedAt: z.iso.datetime(),
  /** Null while it is open. */
  closed: z.object({ by: StaffName, at: z.iso.datetime(), reason: z.string().nullable() }).nullable(),
  /** Every batch in the place with something in it, or with a number saved; of a closed count, what was counted. */
  lines: z.array(StockCountLine),
})
export type StockCount = z.infer<typeof StockCount>

/** What was counted less what was there; null while it is not counted. */
export const countDifference = ({ counted, expected }: Pick<StockCountLine, 'counted' | 'expected'>): number | null =>
  // To a thousandth, as the numbers are written: 0.3 less 0.1 is 0.2.
  counted === null || expected === null ? null : Math.round((counted - expected) * 1000) / 1000

/** POST /api/p/{practiceId}/stock/counts/{countId}/close request. */
export const StockCountClose = z.object({
  /** Why what was counted differs, on every movement it writes; null when nothing does. */
  reason: Reason.nullable(),
})
export type StockCountClose = z.infer<typeof StockCountClose>
