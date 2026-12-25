import { z } from 'zod'
import { Currency, MinorUnits } from './invoices.js'
import { ClientDebt, ClientPath, FiscalReceiptNumber, PaymentMethod } from './payments.js'
import { PracticePath } from './practice.js'
import { ClientName, StaffName } from './visits.js'

/**
 * A client's money without a visit (#62; spec #59, "Routes for the client", "`fiscal_receipt`"; stories 8 to 11; BL-4,
 * BL-6): the clients found by name or phone or by what they owe, one client's account, a payment taken there, and the
 * number of a payment's fiscal receipt. Names and phones travel in bodies, never in a URL.
 */

/** What a client owes, or paid ahead when it is below zero, in one currency. */
const Balance = z.object({ amountMinor: MinorUnits, currency: Currency })

/** POST /api/p/{practiceId}/clients/search request: part of a name, or of a phone in any form; blank for who owes. */
export const ClientSearch = z.object({ text: z.string().trim().max(100) })
export type ClientSearch = z.infer<typeof ClientSearch>

/** The most clients one search answers. */
export const CLIENTS_FOUND_MAX = 50

/** POST /api/p/{practiceId}/clients/search response. */
export const ClientsFound = z.object({
  /** By name, or by what they owe, the most first, when nothing was typed. */
  clients: z.array(
    ClientName.extend({
      /** The primary phone, as it was typed. */
      phone: z.string().nullable(),
      /** Null when nothing was ever charged to them or paid. */
      balance: Balance.nullable(),
    }),
  ),
  /** Whether there are more than `CLIENTS_FOUND_MAX`, which a longer text would narrow. */
  more: z.boolean(),
})
export type ClientsFound = z.infer<typeof ClientsFound>

/** A payment's fiscal receipt as it stands (BL-4). */
export const FiscalReceipt = z.object({
  id: z.uuid(),
  number: FiscalReceiptNumber,
})
export type FiscalReceipt = z.infer<typeof FiscalReceipt>

/** One entry of a client's ledger (BL-6), with the balance after it. */
export const AccountEntry = z.object({
  id: z.uuid(),
  /** What moved the balance. */
  kind: z.enum(['charge', 'charge_reversal', 'payment', 'refund', 'adjustment', 'opening_balance', 'write_off']),
  occurredAt: z.iso.datetime(),
  /** Above zero what the client owes more, below zero what they owe less. */
  amountMinor: MinorUnits,
  balanceAfterMinor: MinorUnits,
  /** The invoice charged, with its visit; null for an entry of none. */
  invoice: z.object({ id: z.uuid(), number: z.string(), visitId: z.uuid().nullable() }).nullable(),
  /** The payment taken; null for an entry of none. */
  payment: z
    .object({ id: z.uuid(), method: PaymentMethod, receivedBy: StaffName, fiscalReceipt: FiscalReceipt.nullable() })
    .nullable(),
})
export type AccountEntry = z.infer<typeof AccountEntry>

/** GET /api/p/{practiceId}/clients/{clientId}/account response. */
export const ClientAccount = z.object({
  client: ClientName.extend({ phone: z.string().nullable() }),
  /** Below zero when they paid ahead. */
  balanceMinor: MinorUnits,
  /** What a payment would settle, and what they paid ahead. */
  debt: ClientDebt,
  /** The oldest first; the last one's balance is the client's. */
  entries: z.array(AccountEntry),
})
export type ClientAccount = z.infer<typeof ClientAccount>

/** The path of a payment taken from a client with no visit: its id, a UUID v7 the client generates. */
export const ClientPaymentPath = ClientPath.extend({ paymentId: z.uuidv7() })
export type ClientPaymentPath = z.infer<typeof ClientPaymentPath>

/** The path of a payment's fiscal receipt: its id, a UUID v7 the client generates. */
export const FiscalReceiptPath = PracticePath.extend({ paymentId: z.uuid(), receiptId: z.uuidv7() })
export type FiscalReceiptPath = z.infer<typeof FiscalReceiptPath>

/** PUT /api/p/{practiceId}/payments/{paymentId}/fiscal-receipts/{receiptId} request. */
export const NewFiscalReceipt = z.object({
  number: FiscalReceiptNumber,
  /** The receipt this one corrects, as the person read it; null for a payment's first. */
  replacesId: z.uuid().nullable(),
})
export type NewFiscalReceipt = z.infer<typeof NewFiscalReceipt>
