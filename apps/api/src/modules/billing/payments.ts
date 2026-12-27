import { and, eq, sql } from 'drizzle-orm'
import { type CurrencyCode, owedInAll, type PAYMENT_METHODS } from '../../platform/db/domains.js'
import { practiceContext } from '../../platform/request-context.js'
import { holdClient } from '../client/index.js'
import { recordFirstReceipt } from './fiscal-receipts.js'
import { type InvoiceView, type IssueRefusal, issueLocked, written } from './invoices.js'
import { invoice, ledgerEntry, payment, paymentAllocation } from './schema.js'
import { clientDebt, holdClientOf, settle } from './settlement.js'
import { openBusinessDate } from './till.js'

/**
 * Take payment (spec #18, "Visit and money behaviour": Take payment; stories 62 to 67; #26), in the request's
 * transaction: the client held, then the invoice, issued first when it is a draft (#25's issue), then the
 * payment taken now at the request's location and received by the actor, its ledger entry moving the client's balance,
 * and what it settles: that invoice, then the client's other issued ones, oldest first, the rest left as a Prepayment
 * (#61, settlement.ts). The database holds the rules whatever this code does: the entry at commit
 * (vetora.incomplete_payment), the allocations within the invoice's total and the payment's amount
 * (vetora.incomplete_allocation), a payment and its allocation never changed (AC-9). A sale to nobody named is paid in
 * full or not at all (#76, ADR 0014).
 */

/** How a payment was made. */
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

/** A payment as it is taken. */
export type PaymentInput = {
  id: string
  amountMinor: bigint
  method: PaymentMethod
  /** The cash handed over, when it was written down. */
  receivedMinor: bigint | null
  /** What the client owed in all as the person taking it read it. */
  owedMinor: bigint
  /** Its fiscal receipt's number, when it is known already (#62). */
  fiscalReceiptNumber: string | null
}

export type PaymentOutcome =
  /** Taken now, or already taken under this id (a retry): the invoice as it now stands. */
  | { status: 'paid' | 'existing'; invoice: InvoiceView }
  /** Another change came first: the version is stale. */
  | { status: 'stale' }
  | PaymentRefusal
  | IssueRefusal

/** Why a payment was not taken, of an invoice or of a client alike. */
type PaymentRefusal =
  /** The payment id names another payment. */
  | { status: 'taken' }
  /** No such invoice, or a discarded one; no such client. */
  | { status: 'missing' }
  /** The client no longer owes what the person read, or paid ahead since; nothing was written. */
  | { status: 'debt-changed' }

/**
 * Whether a payment id is taken already: by this same payment (a retry), by another, or not at all. A payment settles
 * the invoice it was taken for before any other, so one that left this invoice unpaid without giving it anything was
 * taken for another.
 */
async function paymentTaken(
  input: PaymentInput,
  clientId: string | null,
  invoiceId?: string,
): Promise<'this' | 'other' | undefined> {
  const { db } = practiceContext()
  const [row] = await db
    .select({ clientId: payment.clientId, amountMinor: payment.amountMinor, method: payment.method })
    .from(payment)
    .where(eq(payment.id, input.id))
  if (!row) return undefined
  if (row.clientId !== clientId || row.amountMinor !== input.amountMinor || row.method !== input.method) return 'other'
  if (!invoiceId) return 'this'
  const [given] = await db
    .select({ id: paymentAllocation.id })
    .from(paymentAllocation)
    .where(and(eq(paymentAllocation.paymentId, input.id), eq(paymentAllocation.invoiceId, invoiceId)))
    .limit(1)
  if (given) return 'this'
  const { status, remainderMinor } = await written(invoiceId)
  return status === 'issued' && remainderMinor === 0n ? 'this' : 'other'
}

/** A payment, or below zero a refund, with what it says beside its amount. */
type PaymentRow = Pick<typeof payment.$inferInsert, 'method' | 'amountMinor' | 'currency'> & {
  /** Left out when no request names it. */
  id?: string
  /** Null for a sale to nobody named. */
  clientId: string | null
  receivedMinor?: bigint | null
  refundOfPaymentId?: string
  note?: string
}

/**
 * Write a payment, or a refund (#63), with its ledger entry; false when its id came in beside this request, for another
 * client, whose lock this one does not hold. The moment it was taken is now, and it counts in
 * the practice's day of that moment, or in the next once that one is closed (#64, ADR 0012).
 */
export async function writePayment(row: PaymentRow): Promise<boolean> {
  const { db, location, actor } = practiceContext()
  const occurredAt = sql`now()`
  const businessDate = await openBusinessDate()
  const [inserted] = await db
    .insert(payment)
    .values({
      ...row,
      locationId: location.id,
      occurredAt,
      businessDate,
      receivedBy: actor.id,
    })
    .onConflictDoNothing({ target: payment.id })
    .returning({ id: payment.id })
  if (!inserted) return false
  await db.insert(ledgerEntry).values({
    clientId: row.clientId,
    kind: row.amountMinor < 0n ? 'refund' : 'payment',
    amountMinor: -row.amountMinor,
    currency: row.currency,
    paymentId: inserted.id,
  })
  return true
}

/** Record a payment as it was taken, with the number of its fiscal receipt when it was given; false as writePayment(). */
async function recordPayment(input: PaymentInput, clientId: string | null, currency: CurrencyCode): Promise<boolean> {
  const { id, method, amountMinor, receivedMinor } = input
  if (!(await writePayment({ id, clientId, method, amountMinor, receivedMinor, currency }))) return false
  if (input.fiscalReceiptNumber !== null) await recordFirstReceipt(input.id, input.fiscalReceiptNumber)
  return true
}

/** Whether the client still owes in all what the person taking the payment read. */
async function owesAsRead(clientId: string, readMinor: bigint): Promise<boolean> {
  const { unpaid, prepaymentMinor } = await clientDebt(clientId)
  const owed = unpaid.map((item) => ({ ...item, remainderMinor: Number(item.remainderMinor) }))
  return owedInAll(owed, Number(prepaymentMinor)) === Number(readMinor)
}

/**
 * Take a payment from a client with no visit (#62; story 10): it settles their issued invoices, the oldest first, and
 * the rest stays as a Prepayment. A retry with the same payment id changes nothing.
 */
export async function takeClientPayment(
  clientId: string,
  input: PaymentInput,
): Promise<{ status: 'paid' | 'existing' | 'debt-changed' } | PaymentRefusal> {
  if (!(await holdClient(clientId))) return { status: 'missing' }
  const taken = await paymentTaken(input, clientId)
  if (taken) return { status: taken === 'this' ? 'existing' : 'taken' }
  if (!(await owesAsRead(clientId, input.owedMinor))) return { status: 'debt-changed' }
  if (!(await recordPayment(input, clientId, 'AZN'))) return { status: 'taken' }
  await settle(clientId)
  return { status: 'paid' }
}

/**
 * Take a payment for an invoice against the version the person read, and against what the client owed in all. A retry
 * with the same payment id changes nothing, whatever the version, since a payment that issued a draft moved the
 * version on.
 */
export async function takePayment(input: {
  invoiceId: string
  version: number
  payment: PaymentInput
}): Promise<PaymentOutcome> {
  const { db } = practiceContext()
  const clientId = await holdClientOf(input.invoiceId)
  const [row] = await db
    .select({ status: invoice.status, version: invoice.version, currency: invoice.currency })
    .from(invoice)
    .where(eq(invoice.id, input.invoiceId))
    .for('update')
  if (!row || row.status === 'discarded') return { status: 'missing' }
  // Corrected by a colleague since it was read (#63): the visit has another invoice now.
  if (row.status === 'void') return { status: 'stale' }
  const taken = await paymentTaken(input.payment, clientId, input.invoiceId)
  if (taken === 'this') return { status: 'existing', invoice: await written(input.invoiceId) }
  if (taken === 'other') return { status: 'taken' }
  if (row.version !== input.version) return { status: 'stale' }

  if (row.status === 'draft') {
    const refused = await issueLocked(input.invoiceId)
    if (refused) return refused
  }
  if (!clientId) return takeInFull(input.invoiceId, input.payment, row.currency)
  // Counted once the draft is issued: it is owed from then on, less what a Prepayment has just settled of it.
  // A refusal rolls that issue back with the request.
  if (!(await owesAsRead(clientId, input.payment.owedMinor))) return { status: 'debt-changed' }
  if (!(await recordPayment(input.payment, clientId, row.currency))) return { status: 'taken' }
  await settle(clientId, { firstInvoiceId: input.invoiceId })
  return { status: 'paid', invoice: await written(input.invoiceId) }
}

/** Take the whole of what is left of an issued sale to nobody named, who has no account to owe or be owed on. */
async function takeInFull(invoiceId: string, input: PaymentInput, currency: CurrencyCode): Promise<PaymentOutcome> {
  const { db } = practiceContext()
  const { remainderMinor } = await written(invoiceId)
  if (input.amountMinor !== remainderMinor || input.owedMinor !== remainderMinor) return { status: 'debt-changed' }
  if (!(await recordPayment(input, null, currency))) return { status: 'taken' }
  await db.insert(paymentAllocation).values({ paymentId: input.id, invoiceId, amountMinor: input.amountMinor })
  return { status: 'paid', invoice: await written(invoiceId) }
}
