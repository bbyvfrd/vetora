import { z } from 'zod'
import { FiscalReceipt } from './accounts.js'
import { Descriptions } from './descriptions.js'
import { Currency, InvoicePath, InvoiceStatus, MinorUnits } from './invoices.js'
import { PaymentMethod } from './payments.js'
import { CalendarDay } from './practice.js'
import { StockUnit } from './products.js'
import { ClientName, StaffName } from './visit-parts.js'

/**
 * Sales over the counter (spec #75; docs/domain.md §2.3, BL-1; ADR 0014): an invoice with no visit, of products, to a
 * client or to nobody. The invoice's own routes write it (`invoices.ts`, `payments.ts`); here is what the counter reads.
 */

/** GET /api/p/{practiceId}/sales/products response: what the clinic has, to sell or not. */
export const SaleProducts = z.object({
  products: z.array(
    z.object({
      id: z.uuid(),
      names: Descriptions,
      /** As the label says it, "250 mg": text for people. */
      strength: z.string().nullable(),
      unit: StockUnit,
      /** The price of one stock unit now. */
      priceMinor: MinorUnits.nonnegative(),
      currency: Currency,
      /** What can be sold now at the request's location, in the stock unit. */
      onHand: z.number().nonnegative(),
      /** Prescription only, or controlled: it is dispensed, never sold. */
      needsPrescription: z.boolean(),
    }),
  ),
})
export type SaleProducts = z.infer<typeof SaleProducts>

/** GET /api/p/{practiceId}/sales query. */
export const SalesQuery = z.object({
  /** The day, `YYYY-MM-DD` where the practice is; left out for today. */
  day: CalendarDay.optional(),
})
export type SalesQuery = z.infer<typeof SalesQuery>

/** GET /api/p/{practiceId}/sales response: the sales issued on a day at the request's location, and those not finished. */
export const Sales = z.object({
  /** The day shown, `YYYY-MM-DD` where the practice is. */
  day: z.iso.date(),
  /** The newest first, the ones not finished, of any day, before them. */
  sales: z.array(
    z.object({
      id: z.uuid(),
      status: InvoiceStatus,
      /** Null until it is issued. */
      number: z.string().nullable(),
      /** When it was issued, or when it was started. */
      at: z.iso.datetime(),
      /** Who started it. */
      by: StaffName,
      /** Null for nobody named. */
      client: ClientName.nullable(),
      /** What is on it, in the order it was added. */
      items: z.array(Descriptions),
      currency: Currency,
      totalMinor: MinorUnits.nonnegative(),
      /** What is still owed of it. */
      remainderMinor: MinorUnits,
    }),
  ),
})
export type Sales = z.infer<typeof Sales>

/** GET /api/p/{practiceId}/invoices/{invoiceId}/payments response: the payments that settle it, the newest first. */
export const InvoicePayments = z.object({
  payments: z.array(
    z.object({
      id: z.uuid(),
      occurredAt: z.iso.datetime(),
      method: PaymentMethod,
      /** What of it pays this invoice. */
      amountMinor: MinorUnits.positive(),
      receivedBy: StaffName,
      fiscalReceipt: FiscalReceipt.nullable(),
    }),
  ),
})
export type InvoicePayments = z.infer<typeof InvoicePayments>

/**
 * The path of money given back of a sale to nobody named, while it is corrected (#77): its id, a UUID v7 the client
 * generates. The request is a payment's refund (`NewRefund`).
 */
export const InvoiceRefundPath = InvoicePath.extend({ refundId: z.uuidv7() })
export type InvoiceRefundPath = z.infer<typeof InvoiceRefundPath>
