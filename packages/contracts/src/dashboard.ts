import { z } from 'zod'
import { Descriptions } from './descriptions.js'
import { Currency, MinorUnits } from './invoices.js'
import { Batch, StockUnit } from './products.js'
import { ClientName } from './visit-parts.js'

/**
 * The owner's daily view (spec #113, ADR 0022): what every branch invoiced and was paid in a period, and what is owed and
 * what is on the shelves now. No figure is stored: each is counted from the ledger, the payments and the stock.
 */

/** What was invoiced, by what it was for. */
export const Revenue = z.object({
  /** Everything that is neither of the other two. */
  servicesMinor: MinorUnits,
  /** Medicines dispensed, or given at a visit. */
  medicinesMinor: MinorUnits,
  /** Products sold without a prescription. */
  productsMinor: MinorUnits,
})
export type Revenue = z.infer<typeof Revenue>

/** The most batches of a list on the dashboard. */
export const BATCHES_SHOWN = 100

/** A batch with something in it. */
export const ShelfBatch = Batch.extend({
  id: z.uuid(),
  product: z.object({
    id: z.uuid(),
    names: Descriptions,
    /** As the label says it, "250 mg": text for people. */
    strength: z.string().nullable(),
    unit: StockUnit,
  }),
  /** In the product's stock unit. */
  onHand: z.number().positive(),
  branchId: z.uuid(),
  /** The stock location it is kept in. */
  place: z.string(),
  /** What it cost; null when no delivery of it says. */
  costMinor: MinorUnits.nonnegative().nullable(),
})
export type ShelfBatch = z.infer<typeof ShelfBatch>

const ShelfBatches = z.object({
  /** How many there are, the ones left out too. */
  count: z.int().nonnegative(),
  /** The first to expire first, `BATCHES_SHOWN` at most. */
  batches: z.array(ShelfBatch),
})

/** GET /api/p/{practiceId}/dashboard response. */
export const Dashboard = z.object({
  /** The practice's today, `YYYY-MM-DD`, which the expiry dates are counted from. */
  today: z.iso.date(),
  /** The days asked for, both in it: what `revenue` and `payments` are of. */
  period: z.object({ from: z.iso.date(), to: z.iso.date() }),
  currency: Currency,
  /** The main branch first; one no longer in use while there is anything of it. */
  branches: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      /** What it invoiced in the period, less what it corrected in it. */
      revenue: Revenue,
      /** What it was paid in the period, less what it gave back, as its Till counts it. */
      payments: z.object({ cashMinor: MinorUnits, cardMinor: MinorUnits, transferMinor: MinorUnits }),
      /** What is not paid now of its invoices to clients who owe. */
      unpaidMinor: MinorUnits.nonnegative(),
      stock: z.object({
        /** What everything on its shelves cost; a batch whose cost is not known counts for nothing. */
        costMinor: MinorUnits.nonnegative(),
        /** What of that is past its last day. */
        expiredMinor: MinorUnits.nonnegative(),
      }),
    }),
  ),
  /** What clients owe now: the branches' `unpaidMinor` and `openingMinor`, less `heldMinor`. */
  debt: z.object({
    /** The balances of the clients who owe, added up (BL-6). */
    totalMinor: MinorUnits.nonnegative(),
    /** How many owe. */
    clients: z.int().nonnegative(),
    /** What is left of the debts brought from before vetora, which belong to no branch. */
    openingMinor: MinorUnits.nonnegative(),
    /** What the same clients paid that no issued invoice has taken: held while an invoice is corrected. */
    heldMinor: MinorUnits.nonnegative(),
  }),
  /** The batches that expire within `EXPIRING_DAYS`, and those that have expired. */
  expiring: ShelfBatches,
  /** The batches whose cost is not known. */
  uncosted: ShelfBatches,
})
export type Dashboard = z.infer<typeof Dashboard>

/** The most entries of the revenue read at once, the newest. */
export const REVENUE_ENTRIES_SHOWN = 200

/** GET /api/p/{practiceId}/dashboard/revenue response: the entries of the ledger a period's revenue is made of. */
export const RevenueEntries = z.object({
  /** The newest first, `REVENUE_ENTRIES_SHOWN` at most. */
  entries: z.array(
    Revenue.extend({
      id: z.uuid(),
      /** `charge` is an invoice issued, `charge_reversal` one corrected, whose amounts are below zero. */
      kind: z.enum(['charge', 'charge_reversal']),
      occurredAt: z.iso.datetime(),
      branchId: z.uuid(),
      invoice: z.object({
        id: z.uuid(),
        number: z.string(),
        /** The visit it is for; null for a sale over the counter. */
        visitId: z.uuid().nullable(),
      }),
      /** Null for nobody named. */
      client: ClientName.nullable(),
    }),
  ),
  /** Whether there are older ones. */
  more: z.boolean(),
})
export type RevenueEntries = z.infer<typeof RevenueEntries>
