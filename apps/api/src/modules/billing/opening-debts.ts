import { eq, inArray } from 'drizzle-orm'
import { inParts } from '../../platform/db/parts.js'
import { practiceContext } from '../../platform/request-context.js'
import { holdClients } from '../client/index.js'
import { ledgerEntry, payment } from './schema.js'
import { settle } from './settlement.js'

/**
 * The debts clients came to vetora with (spec #108, story 7; ADR 0021): one entry of a client's ledger, which payments
 * settle as they do an invoice (settlement.ts).
 */

/** The clients whose old debt was brought in already. */
export async function clientsWithOpeningDebt(): Promise<Set<string>> {
  const { db } = practiceContext()
  const rows = await db
    .select({ clientId: ledgerEntry.clientId })
    .from(ledgerEntry)
    .where(eq(ledgerEntry.kind, 'opening_balance'))
  return new Set(rows.flatMap(({ clientId }) => clientId ?? []))
}

/** Settle what any of these clients owes with what is left of what they paid. The caller holds them. */
async function settlePaid(clientIds: readonly string[], importBatchId?: string): Promise<void> {
  const { db } = practiceContext()
  for (const part of inParts(clientIds)) {
    const paid = await db
      .selectDistinct({ clientId: payment.clientId })
      .from(payment)
      .where(inArray(payment.clientId, part))
    for (const { clientId } of paid) if (clientId) await settle(clientId, { importBatchId })
  }
}

/** Write what each client owed, now; what somebody paid ahead before their debt came settles it. */
export async function bringOpeningDebts(
  importBatchId: string,
  debts: readonly { clientId: string; amountMinor: bigint }[],
): Promise<void> {
  const { db } = practiceContext()
  const clientIds = debts.map(({ clientId }) => clientId)
  // Held before anything is written, so a payment being taken is either seen here or sees the debt.
  await holdClients(clientIds)
  for (const part of inParts(debts)) {
    await db
      .insert(ledgerEntry)
      .values(
        part.map((debt) => ({ ...debt, kind: 'opening_balance' as const, currency: 'AZN' as const, importBatchId })),
      )
  }
  await settlePaid(clientIds, importBatchId)
}

/**
 * Take an import back by `revert` with the clients who owe by it held, so that a payment of one of them comes before
 * or after; what they had paid ahead is theirs again, and settles whatever else they owe by now.
 */
export async function withoutOpeningDebts<Result>(
  importBatchId: string,
  revert: () => Promise<Result>,
): Promise<Result> {
  const { db } = practiceContext()
  const rows = await db
    .select({ clientId: ledgerEntry.clientId })
    .from(ledgerEntry)
    .where(eq(ledgerEntry.importBatchId, importBatchId))
  const clientIds = rows.flatMap(({ clientId }) => clientId ?? [])
  await holdClients(clientIds)
  const result = await revert()
  await settlePaid(clientIds)
  return result
}
