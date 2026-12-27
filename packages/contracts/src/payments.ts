import { z } from 'zod'
import { Currency, InvoicePath, MinorUnits } from './invoices.js'
import { PracticePath } from './practice.js'

/**
 * Take payment (spec #18, "Visit and money behaviour": Take payment; stories 62 to 67; #26): a payment against a
 * visit's invoice, which issues it first when it is a draft. The payment is created by a `PUT` on an id the client
 * generates, so a retry changes nothing, and carries the invoice's version in `If-Match` (`InvoiceChangeHeaders`), so a
 * payment is never taken for an invoice that changed since it was read. Its amount travels in whole minor units (IN-4):
 * the person types manat, and the web app turns it into qəpik. It settles that invoice first, then the client's other
 * issued ones, oldest first, and what is left stays as a Prepayment (#61, `allocatePayment()`).
 */

/** The path of a payment of an invoice: its id, a UUID v7 the client generates when the dialog opens. */
export const PaymentPath = InvoicePath.extend({ paymentId: z.uuidv7() })
export type PaymentPath = z.infer<typeof PaymentPath>

/** How the client paid. */
export const PAYMENT_METHODS = ['cash', 'card', 'transfer'] as const
export const PaymentMethod = z.enum(PAYMENT_METHODS)
export type PaymentMethod = z.infer<typeof PaymentMethod>

/**
 * The most one payment can be, a million manat: far above any bill, so a slipped key is caught, and every sum of
 * payments stays a whole number JavaScript holds exactly.
 */
export const PAYMENT_MAX_MINOR = 100_000_000

/** The number the clinic's own cash register printed on a payment's receipt (BL-4; #62). */
export const FiscalReceiptNumber = z.string().trim().min(1).max(40)

/**
 * PUT /api/p/{practiceId}/invoices/{invoiceId}/payments/{paymentId} request, and of a payment taken with no visit
 * (`ClientPaymentPath`, #62): what was paid, and how. Above zero.
 */
export const NewPayment = z
  .object({
    /** The amount in whole minor units: 2550 is 25,50 ₼. */
    amountMinor: MinorUnits.positive().max(PAYMENT_MAX_MINOR),
    method: PaymentMethod,
    /** The cash the client handed over, when it was written down; the change is what is above the amount. */
    receivedMinor: MinorUnits.positive().max(PAYMENT_MAX_MINOR).nullable(),
    /**
     * What the client owed in all as the person read it (`owedInAll()`): refused with 409 when it is no longer so, or
     * two people taking the same debt would turn the second payment into a Prepayment.
     */
    owedMinor: MinorUnits,
    /** The fiscal receipt's number, when it is known already; it can be recorded later (`NewFiscalReceipt`). */
    fiscalReceiptNumber: FiscalReceiptNumber.nullable(),
  })
  .refine(({ method, receivedMinor }) => receivedMinor === null || method === 'cash', {
    path: ['receivedMinor'],
    message: 'Only cash is received',
  })
  .refine(({ amountMinor, receivedMinor }) => receivedMinor === null || receivedMinor >= amountMinor, {
    path: ['receivedMinor'],
    message: 'At least the amount',
  })
export type NewPayment = z.infer<typeof NewPayment>

/** The path of a client: their id. */
export const ClientPath = PracticePath.extend({ clientId: z.uuid() })
export type ClientPath = z.infer<typeof ClientPath>

/** GET /api/p/{practiceId}/clients/{clientId}/debt response: what a payment would settle. */
export const ClientDebt = z.object({
  /** Their opening debt (ADR 0021), then their issued invoices, that are not paid in full, the oldest first. */
  unpaid: z.array(
    z.object({
      /** Null for the opening debt, and its number with it. */
      invoiceId: z.uuid().nullable(),
      /** The visit it charges; null for a sale at the counter. */
      visitId: z.uuid().nullable(),
      number: z.string().nullable(),
      /** UTC instant, shown in the practice's time zone. */
      issuedAt: z.iso.datetime(),
      /** What is still owed of it. */
      remainderMinor: MinorUnits.positive(),
    }),
  ),
  /** What they paid that no invoice has taken yet; the next issued or paid one does. */
  prepaymentMinor: MinorUnits.nonnegative(),
  /** What was paid of a corrected invoice, held for the draft in its place until that is issued (#63). */
  held: z.array(z.object({ invoiceId: z.uuid(), amountMinor: MinorUnits.positive() })),
  currency: Currency,
})
export type ClientDebt = z.infer<typeof ClientDebt>
