import { eq } from 'drizzle-orm'
import { splitRefund } from '../../platform/db/domains.js'
import { practiceContext } from '../../platform/request-context.js'
import { holdClient } from '../client/index.js'
import { type PaymentMethod, writePayment } from './payments.js'
import { payment } from './schema.js'
import { release, settle, standingAllocations, unusedPayments } from './settlement.js'

/**
 * A payment given back, whole or in part (#63; spec #59, story 12; ADR 0012): a negative payment of its own that names
 * the one it gives back, with why, now and at the request's location. It takes what no invoice took of that payment
 * first, then releases what it settled, the newest invoice first, which the client owes again; what they paid ahead
 * otherwise then settles that. The database holds at commit that no more is given back than was paid
 * (vetora.incomplete_refund).
 */

export type RefundOutcome =
  /** Given back now, or already under this id (a retry): whose account it is on. */
  | { status: 'refunded' | 'existing'; clientId: string }
  /** The refund id names another payment. */
  | { status: 'taken' }
  /** No such payment, or a refund itself. */
  | { status: 'missing' }
  /** More than what is left of the payment. */
  | { status: 'above' }

type RefundInput = { id: string; paymentId: string; amountMinor: bigint; method: PaymentMethod; reason: string }

export async function refundPayment(input: RefundInput): Promise<RefundOutcome> {
  const { db } = practiceContext()
  const [paid] = await db.select().from(payment).where(eq(payment.id, input.paymentId))
  // A counter sale's payment has no client (feature 10); nothing makes one yet.
  if (!paid?.clientId || paid.amountMinor < 0n) return { status: 'missing' }
  const { clientId, currency } = paid
  await holdClient(clientId)

  const [stored] = await db.select().from(payment).where(eq(payment.id, input.id))
  if (stored) {
    const same =
      stored.refundOfPaymentId === input.paymentId &&
      stored.amountMinor === -input.amountMinor &&
      stored.method === input.method &&
      stored.note === input.reason
    return same ? { status: 'existing', clientId } : { status: 'taken' }
  }

  const unusedMinor = (await unusedPayments(clientId)).find(({ id }) => id === input.paymentId)?.unusedMinor ?? 0n
  const settled = await standingAllocations({ paymentId: input.paymentId })
  const { released, aboveMinor } = splitRefund(
    Number(input.amountMinor),
    Number(unusedMinor),
    settled.map(({ invoiceId, standingMinor }) => ({ invoiceId, remainderMinor: Number(standingMinor) })),
  )
  if (aboveMinor > 0) return { status: 'above' }
  // It takes them in their order, each in full before the next, so the first ones of `settled` are the released ones.
  await release(
    settled
      .slice(0, released.length)
      .map((of, index) => ({ of, amountMinor: BigInt(released[index]?.amountMinor ?? 0) })),
  )
  const written = await writePayment({
    id: input.id,
    clientId,
    method: input.method,
    amountMinor: -input.amountMinor,
    currency,
    refundOfPaymentId: input.paymentId,
    note: input.reason,
  })
  if (!written) return { status: 'taken' }
  await settle(clientId)
  return { status: 'refunded', clientId }
}
