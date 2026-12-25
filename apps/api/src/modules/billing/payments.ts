import { and, eq, sql } from 'drizzle-orm'
import { type CurrencyCode, owedInAll, type PAYMENT_METHODS } from '../../platform/db/domains.js'
import { practiceDayOf } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { type InvoiceView, issueLocked, written } from './invoices.js'
import { invoice, ledgerEntry, payment, paymentAllocation } from './schema.js'
import { clientDebt, holdClientOf, settle } from './settlement.js'

/**
 * Take payment (spec #18, "Visit and money behaviour": Take payment; stories 62 to 67; #26), in the request's
 * transaction: the client held, then the invoice, issued first when it is a draft (#25's issue), then the
 * payment taken now at the request's location and received by the actor, its ledger entry moving the client's balance,
 * and what it settles: that invoice, then the client's other issued ones, oldest first, the rest left as a Prepayment
 * (#61, settlement.ts). The database holds the rules whatever this code does: the entry at commit
 * (vetora.incomplete_payment), the allocations within the invoice's total and the payment's amount
 * (vetora.incomplete_allocation), a payment and its allocation never changed (AC-9).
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
}

export type PaymentOutcome =
  /** Taken now, or already taken under this id (a retry): the invoice as it now stands. */
  | { status: 'paid' | 'existing'; invoice: InvoiceView }
  /** The payment id names another payment. */
  | { status: 'taken' }
  /** Another change came first: the version is stale. */
  | { status: 'stale' }
  /** No such invoice, or a discarded one. */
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
  clientId: string,
  invoiceId: string,
): Promise<'this' | 'other' | undefined> {
  const { db } = practiceContext()
  const [row] = await db
    .select({ clientId: payment.clientId, amountMinor: payment.amountMinor, method: payment.method })
    .from(payment)
    .where(eq(payment.id, input.id))
  if (!row) return undefined
  if (row.clientId !== clientId || row.amountMinor !== input.amountMinor || row.method !== input.method) return 'other'
  const [given] = await db
    .select({ id: paymentAllocation.id })
    .from(paymentAllocation)
    .where(and(eq(paymentAllocation.paymentId, input.id), eq(paymentAllocation.invoiceId, invoiceId)))
    .limit(1)
  if (given) return 'this'
  const { status, remainderMinor } = await written(invoiceId)
  return status === 'issued' && remainderMinor === 0n ? 'this' : 'other'
}

/**
 * Write a payment with its ledger entry; false when its id came in beside this request, for another client, whose lock
 * this one does not hold. The moment it was taken is now, and the practice's day of that moment is the one the day
 * close counts it in (spec 0002, "Value sourcing": Record a payment).
 */
async function recordPayment(input: PaymentInput, clientId: string | null, currency: CurrencyCode): Promise<boolean> {
  const { db, location, actor } = practiceContext()
  const occurredAt = sql`now()`
  const inserted = await db
    .insert(payment)
    .values({
      id: input.id,
      locationId: location.id,
      clientId,
      method: input.method,
      amountMinor: input.amountMinor,
      receivedMinor: input.receivedMinor,
      currency,
      occurredAt,
      businessDate: practiceDayOf(occurredAt),
      receivedBy: actor.id,
    })
    .onConflictDoNothing({ target: payment.id })
    .returning({ id: payment.id })
  if (inserted.length === 0) return false
  await db.insert(ledgerEntry).values({
    clientId,
    kind: 'payment',
    amountMinor: -input.amountMinor,
    currency,
    paymentId: input.id,
  })
  return true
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
  if (!clientId) return { status: 'missing' }
  const [row] = await db
    .select({ status: invoice.status, version: invoice.version, currency: invoice.currency })
    .from(invoice)
    .where(eq(invoice.id, input.invoiceId))
    .for('update')
  if (!row || (row.status !== 'draft' && row.status !== 'issued')) return { status: 'missing' }
  const taken = await paymentTaken(input.payment, clientId, input.invoiceId)
  if (taken === 'this') return { status: 'existing', invoice: await written(input.invoiceId) }
  if (taken === 'other') return { status: 'taken' }
  if (row.version !== input.version) return { status: 'stale' }

  if (row.status === 'draft') await issueLocked(input.invoiceId)
  // Counted once the draft is issued: it is owed from then on, less what a Prepayment has just settled of it.
  // A refusal rolls that issue back with the request.
  const { unpaid, prepaymentMinor } = await clientDebt(clientId)
  const owed = unpaid.map((item) => ({ ...item, remainderMinor: Number(item.remainderMinor) }))
  if (owedInAll(owed, Number(prepaymentMinor)) !== Number(input.payment.owedMinor)) {
    return { status: 'debt-changed' }
  }
  if (!(await recordPayment(input.payment, clientId, row.currency))) return { status: 'taken' }
  await settle(clientId, input.invoiceId)
  return { status: 'paid', invoice: await written(input.invoiceId) }
}

/** A client's balance (BL-6; spec 0002, "Value sourcing": Show a client's balance): positive is Balance due, negative a Prepayment. */
export type ClientBalance = { amountMinor: bigint; currency: CurrencyCode }

/**
 * A client's balance read from `client_balance`, the sum of their ledger rows; null for a client with none. One
 * currency per practice today, so one row at most.
 */
export async function clientBalance(clientId: string): Promise<ClientBalance | null> {
  const { db } = practiceContext()
  const result = await db.execute<{ balance_minor: string; currency: CurrencyCode }>(
    sql`select balance_minor, currency from client_balance where client_id = ${clientId}`,
  )
  const [row] = result.rows
  return row ? { amountMinor: BigInt(row.balance_minor), currency: row.currency } : null
}
