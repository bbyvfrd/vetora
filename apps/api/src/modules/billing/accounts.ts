import { asc, eq, inArray, sql } from 'drizzle-orm'
import type { CurrencyCode } from '../../platform/db/domains.js'
import { staffMember } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { currentReceipts, type Receipt } from './fiscal-receipts.js'
import type { PaymentMethod } from './payments.js'
import { invoice, type LEDGER_ENTRY_KINDS, ledgerEntry, payment } from './schema.js'
import {
  type ClientDebt,
  clientDebt,
  type StandingAllocation,
  standingAllocations,
  unusedPayments,
} from './settlement.js'

/**
 * A client's account (BL-6; #62; spec #59, stories 8 and 9; spec 0002, "Value sourcing": Show a client's balance): the
 * balance is the sum of the ledger's rows, read from the `client_balance` view and never stored, and the account is
 * those rows in the order they came, each with the balance after it.
 */

/** A client's balance: positive is Balance due, negative a Prepayment. */
export type ClientBalance = { amountMinor: bigint; currency: CurrencyCode }

type BalanceRow = { client_id: string; balance_minor: string; currency: CurrencyCode }
const balancesById = (rows: BalanceRow[]) =>
  new Map<string, ClientBalance>(
    rows.map((row) => [row.client_id, { amountMinor: BigInt(row.balance_minor), currency: row.currency }]),
  )

/** The clients' balances by id; a client nothing was charged to or paid by is not in the map. One currency per practice. */
export async function clientBalances(clientIds: readonly string[]): Promise<Map<string, ClientBalance>> {
  if (clientIds.length === 0) return new Map()
  const { db } = practiceContext()
  const { rows } = await db.execute<BalanceRow>(
    sql`select client_id, balance_minor, currency from client_balance where ${inArray(sql`client_id`, [...clientIds])}`,
  )
  return balancesById(rows)
}

/** The clients who owe, the most first, with what they owe (#62). */
export async function debtors(limit: number): Promise<Map<string, ClientBalance>> {
  const { db } = practiceContext()
  const { rows } = await db.execute<BalanceRow>(
    sql`select client_id, balance_minor, currency from client_balance where balance_minor > 0
        order by balance_minor desc, client_id limit ${limit}`,
  )
  return balancesById(rows)
}

/** One entry of a client's ledger, with the balance after it. */
export type AccountEntry = {
  id: string
  kind: (typeof LEDGER_ENTRY_KINDS)[number]
  occurredAt: Date
  amountMinor: bigint
  balanceAfterMinor: bigint
  invoice: { id: string; number: string; visitId: string | null } | null
  payment: {
    id: string
    method: PaymentMethod
    receivedBy: { id: string; displayName: string }
    fiscalReceipt: Receipt | null
    /** What a refund takes back first, and what it then releases, the newest invoice first (#63). */
    unusedMinor: bigint
    settled: Settled[]
  } | null
  /** Why a payment was refunded or an invoice corrected. */
  reason: string | null
}

/** What a payment still settles of one invoice, or is held for a correction's draft, which has no number yet. */
export type Settled = Pick<StandingAllocation, 'invoiceId' | 'number'> & { remainderMinor: bigint }

/** What each of the client's payments settles, by the payment's id. */
async function settledByPayment(clientId: string): Promise<Map<string, Settled[]>> {
  const byPayment = new Map<string, Settled[]>()
  for (const { paymentId, invoiceId, number, standingMinor } of await standingAllocations({ clientId })) {
    const settled = byPayment.get(paymentId) ?? []
    byPayment.set(paymentId, settled)
    // One invoice's allocations come one after the other.
    const last = settled.at(-1)
    if (last?.invoiceId === invoiceId) last.remainderMinor += standingMinor
    else settled.push({ invoiceId, number, remainderMinor: standingMinor })
  }
  return byPayment
}

export type Account = { balanceMinor: bigint; debt: ClientDebt; entries: AccountEntry[] }

/** A client's account, the oldest entry first. */
export async function clientAccount(clientId: string): Promise<Account> {
  const { db } = practiceContext()
  const rows = await db
    .select({
      id: ledgerEntry.id,
      kind: ledgerEntry.kind,
      occurredAt: ledgerEntry.occurredAt,
      amountMinor: ledgerEntry.amountMinor,
      invoice: { id: invoice.id, number: invoice.number, visitId: invoice.encounterId },
      voidReason: invoice.voidReason,
      payment: { id: payment.id, method: payment.method },
      note: payment.note,
      receivedBy: { id: staffMember.id, displayName: staffMember.displayName },
    })
    .from(ledgerEntry)
    .leftJoin(invoice, eq(invoice.id, ledgerEntry.invoiceId))
    .leftJoin(payment, eq(payment.id, ledgerEntry.paymentId))
    .leftJoin(staffMember, eq(staffMember.id, payment.receivedBy))
    .where(eq(ledgerEntry.clientId, clientId))
    .orderBy(asc(ledgerEntry.occurredAt), asc(ledgerEntry.id))
  const receipts = await currentReceipts(rows.flatMap((row) => row.payment?.id ?? []))
  const settled = await settledByPayment(clientId)
  const unused = new Map((await unusedPayments(clientId)).map(({ id, unusedMinor }) => [id, unusedMinor]))
  let balanceMinor = 0n
  const entries = rows.map((row): AccountEntry => {
    balanceMinor += row.amountMinor
    const { invoice: charged, payment: paid, receivedBy } = row
    // An entry names an issued invoice (invoice_issued_check: it has a number), and a payment someone received (its key).
    if (charged && charged.number === null) throw new Error('a ledger entry of an invoice without its number')
    if (paid && !receivedBy) throw new Error('a payment nobody received')
    return {
      id: row.id,
      kind: row.kind,
      occurredAt: row.occurredAt,
      amountMinor: row.amountMinor,
      balanceAfterMinor: balanceMinor,
      invoice: charged ? { ...charged, number: charged.number as string } : null,
      payment:
        paid && receivedBy
          ? {
              ...paid,
              receivedBy,
              fiscalReceipt: receipts.get(paid.id) ?? null,
              unusedMinor: unused.get(paid.id) ?? 0n,
              settled: settled.get(paid.id) ?? [],
            }
          : null,
      // The charge of a void invoice stands as it was; its reversal says why.
      reason: row.kind === 'charge_reversal' ? row.voidReason : row.note,
    }
  })
  return { balanceMinor, debt: await clientDebt(clientId), entries }
}
