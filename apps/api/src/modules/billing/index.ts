/**
 * The public interface of the Billing & Payments module (spec 0001, "Repository layout"): a visit's invoice created
 * with its first line, its lines changed while a draft, issued with its number and the client's charge, and read; the
 * invoice state of each visit for Visits today; and the discard Cancel visit asks for (#25). Take payment, which issues
 * a draft and records the payment with its ledger entry and allocation, and a client's balance (#26); what the client owes in
 * all, which a payment settles, and what they paid ahead, which the next invoice takes (#61). The line of a
 * medicine dispensed (#45) or given (#46), on the visit's draft. A discount on a line or the whole invoice (#60). A payment given
 * back, and an issued invoice corrected (#63). A day of the till, and its close (#64). Every function runs in the request's transaction.
 */
export {
  type Account,
  type AccountEntry,
  type ClientBalance,
  clientAccount,
  clientBalances,
  debtors,
} from './accounts.js'
export { type CorrectionOutcome, correctInvoice } from './corrections.js'
export type { DiscountInput } from './discounts.js'
export { type Receipt, type ReceiptOutcome, recordReceipt } from './fiscal-receipts.js'
export {
  addLine,
  addMedicineLine,
  type CreateOutcome,
  createInvoice,
  type DiscountOutcome,
  discardVisitInvoice,
  type GivenDiscount,
  type InvoiceChange,
  type InvoiceState,
  type InvoiceView,
  invoiceStates,
  issueInvoice,
  type LineOutcome,
  lockVisitDraft,
  readInvoice,
  removeLine,
  setInvoiceDiscount,
  setLineDiscount,
  setQuantity,
  visitInvoice,
} from './invoices.js'
export {
  type PaymentInput,
  type PaymentMethod,
  type PaymentOutcome,
  takeClientPayment,
  takePayment,
} from './payments.js'
export { type RefundOutcome, refundPayment } from './refunds.js'
export { type ClientDebt, clientDebt } from './settlement.js'
export { closeDay, type DayCloseOutcome, type TillDay, tillDay } from './till.js'
