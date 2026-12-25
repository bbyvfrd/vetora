import { z } from 'zod'
import { Descriptions } from './descriptions.js'
import { PracticePath } from './practice.js'

/**
 * The products a clinic prescribes and uses (spec #41, "Contracts and routes": search products; #43), as the visit
 * page's medication search reads them. The page holds the whole list and searches it by name in any of the three
 * languages, as it does the price list. And the lots a product can be taken from now (#45).
 */

/** What a product is: a drug is prescribed or given, a consumable is used up, a retail product is sold. */
export const ProductKind = z.enum(['drug', 'consumable', 'retail'])
export type ProductKind = z.infer<typeof ProductKind>

/** What a product is counted in: its doses, quantities and prices are per one of these. */
export const STOCK_UNITS = ['ml', 'tablet', 'piece', 'gram', 'ampoule'] as const
export const StockUnit = z.enum(STOCK_UNITS)
export type StockUnit = z.infer<typeof StockUnit>

/** GET /api/p/{practiceId}/products response: the active products. */
export const Products = z.object({
  products: z.array(
    z.object({
      id: z.uuid(),
      names: Descriptions,
      kind: ProductKind,
      stockUnit: StockUnit,
      /** Stock units in a pack; null when it is not sold in packs. */
      packSize: z.number().positive().nullable(),
      /** As the label says it, "250 mg": text for people. */
      strength: z.string().nullable(),
      /** Every movement of it enters the controlled drug register (RX-4). */
      isControlled: z.boolean(),
    }),
  ),
})
export type Products = z.infer<typeof Products>

/** The path of a product's lots. */
export const ProductPath = PracticePath.extend({ productId: z.uuid() })
export type ProductPath = z.infer<typeof ProductPath>

/** What tells a batch apart on the shelf: its number and its expiry date, `YYYY-MM-DD`, the last day it may be used. */
export const Batch = z.object({ number: z.string(), expiryOn: z.iso.date() })
export type Batch = z.infer<typeof Batch>

/**
 * GET /api/p/{practiceId}/products/{productId}/lots response: the lots the product can be taken from at the request's
 * location, earliest expiry first; an empty, expired or quarantined one is left out (RX-1).
 */
export const UsableLots = z.object({
  lots: z.array(
    Batch.extend({
      id: z.uuid(),
      /** In the product's stock unit. */
      onHand: z.number().positive(),
      /** Where in the location it is kept; null when the location has only one place. */
      stockLocation: z.string().nullable(),
    }),
  ),
})
export type UsableLots = z.infer<typeof UsableLots>
