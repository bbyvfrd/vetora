import { z } from 'zod'
import { Descriptions } from './invoices.js'

/**
 * The products a clinic prescribes and uses (spec #41, "Contracts and routes": search products; #43), as the visit
 * page's medication search reads them. The page holds the whole list and searches it by name in any of the three
 * languages, as it does the price list.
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
    }),
  ),
})
export type Products = z.infer<typeof Products>
