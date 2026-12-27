/**
 * What an amount settles (#61; spec #59, "Allocation"): the one place it is worked out, which the API writes by and
 * the take payment dialog shows by. Amounts are whole minor units.
 */

/**
 * Something still owed: an issued invoice, the draft a payment will issue, or with no id the client's opening debt, the
 * one they came to the clinic's books with (ADR 0021); for a refund, what a payment settled of one.
 */
export type Owed = { invoiceId: string | null; remainderMinor: number }

/**
 * Settle `owed` with `amountMinor` in the order given, each invoice in full before the next takes any (BL-5): what goes
 * to each; what is still owed then; and what is left of the amount, which stays with the client as a Prepayment.
 */
export function allocatePayment(amountMinor: number, owed: readonly Owed[]) {
  const allocations: { invoiceId: string | null; amountMinor: number }[] = []
  let leftMinor = amountMinor
  const rest = owed.map(({ invoiceId, remainderMinor }): Owed => {
    const taken = Math.max(0, Math.min(leftMinor, remainderMinor))
    if (taken > 0) allocations.push({ invoiceId, amountMinor: taken })
    leftMinor -= taken
    return { invoiceId, remainderMinor: remainderMinor - taken }
  })
  return { allocations, owed: rest.filter(({ remainderMinor }) => remainderMinor > 0), leftMinor }
}

/**
 * What a refund of `amountMinor` takes back of a payment (#63, ADR 0012): what no invoice took of it first, then what it
 * settled, in the order given, the newest invoice first; each of these the client owes again.
 */
export function splitRefund(amountMinor: number, unusedMinor: number, settled: readonly Owed[]) {
  const fromUnusedMinor = Math.min(amountMinor, unusedMinor)
  const { allocations, leftMinor } = allocatePayment(amountMinor - fromUnusedMinor, settled)
  return { fromUnusedMinor, released: allocations, aboveMinor: leftMinor }
}

/**
 * What a client owes in all: what is owed, less what they paid ahead. Below zero when they paid more. The person taking
 * a payment sends what they read (`NewPayment.owedMinor`), and the API works out the same.
 */
export const owedInAll = (owed: readonly Owed[], prepaymentMinor: number) =>
  owed.reduce((sum, { remainderMinor }) => sum + remainderMinor, 0) - prepaymentMinor
