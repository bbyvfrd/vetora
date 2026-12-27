import { and, desc, eq, gte, inArray, isNull, lte, type SQL, sql } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type { CurrencyCode } from '../../platform/db/domains.js'
import { practiceDayOf } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { type INVOICE_LINE_KINDS, invoice, invoiceLine, ledgerEntry, payment, paymentAllocation } from './schema.js'
import { openingRemainder, remainder, unused } from './settlement.js'

/**
 * The money of the owner's daily view (spec #113, ADR 0022), of every branch at once, counted from the ledger and the
 * payments each time it is read (BL-6). Amounts are by branch where a row has one.
 */

type Days = { from: string; to: string }
const within = (day: SQL, { from, to }: Days) => and(gte(day, from), lte(day, to))

/** What an invoice's lines were for. */
export type Revenue = { services: bigint; medicines: bigint; products: bigint }
const nothing = (): Revenue => ({ services: 0n, medicines: 0n, products: 0n })

const PART_OF: Record<(typeof INVOICE_LINE_KINDS)[number], keyof Revenue> = {
  service: 'services',
  boarding_night: 'services',
  lab_test: 'services',
  other: 'services',
  dispense: 'medicines',
  administration: 'medicines',
  sale: 'products',
}

/** The entries that are revenue, of a period: an invoice issued, and one corrected, on the day it was. */
const revenueOf = (days: Days) =>
  and(
    inArray(ledgerEntry.kind, ['charge', 'charge_reversal']),
    within(practiceDayOf(sql`${ledgerEntry.occurredAt}`), days),
  )

/** The live lines' total, which the entry's amount is (assert_invoice(), assert_void()), with the entry's sign. */
const signedTotal = sql<string>`sum(case when ${ledgerEntry.amountMinor} < 0 then -${invoiceLine.totalMinor} else ${invoiceLine.totalMinor} end)`
const isLive = and(eq(invoiceLine.invoiceId, ledgerEntry.invoiceId), isNull(invoiceLine.removedAt))

/** What each branch invoiced in a period, less what it corrected. */
export async function revenueByBranch(days: Days): Promise<Map<string, Revenue>> {
  const { db } = practiceContext()
  const rows = await db
    .select({ branchId: invoice.locationId, kind: invoiceLine.kind, total: signedTotal })
    .from(ledgerEntry)
    .innerJoin(invoice, eq(invoice.id, ledgerEntry.invoiceId))
    .innerJoin(invoiceLine, isLive)
    .where(revenueOf(days))
    .groupBy(invoice.locationId, invoiceLine.kind)
  const byBranch = new Map<string, Revenue>()
  for (const { branchId, kind, total } of rows) {
    const revenue = byBranch.get(branchId) ?? nothing()
    byBranch.set(branchId, revenue)
    revenue[PART_OF[kind]] += BigInt(total)
  }
  return byBranch
}

/** The newest entries of a period's revenue, `shown` at most, each with what its invoice was for. */
export async function revenueEntries(days: Days, shown: number) {
  const { db } = practiceContext()
  const rows = await db
    .select({
      id: ledgerEntry.id,
      reverses: sql<boolean>`${ledgerEntry.kind} = 'charge_reversal'`,
      occurredAt: ledgerEntry.occurredAt,
      clientId: ledgerEntry.clientId,
      branchId: invoice.locationId,
      invoice: { id: invoice.id, number: invoice.number, visitId: invoice.encounterId },
    })
    .from(ledgerEntry)
    .innerJoin(invoice, eq(invoice.id, ledgerEntry.invoiceId))
    .where(revenueOf(days))
    .orderBy(desc(ledgerEntry.occurredAt), desc(ledgerEntry.id))
    .limit(shown + 1)
  const entries = rows.slice(0, shown)
  const parts =
    entries.length === 0
      ? []
      : await db
          .select({ id: ledgerEntry.id, kind: invoiceLine.kind, total: signedTotal })
          .from(ledgerEntry)
          .innerJoin(invoiceLine, isLive)
          .where(
            inArray(
              ledgerEntry.id,
              entries.map(({ id }) => id),
            ),
          )
          .groupBy(ledgerEntry.id, invoiceLine.kind)
  const revenue = new Map(entries.map(({ id }) => [id, nothing()]))
  for (const { id, kind, total } of parts) {
    const of = revenue.get(id)
    if (of) of[PART_OF[kind]] += BigInt(total)
  }
  return {
    entries: entries.map(({ invoice: { number, ...charged }, ...entry }) => {
      // invoice_issued_check: a charged invoice has its number.
      if (number === null) throw new Error('a ledger entry of an invoice without its number')
      return { ...entry, invoice: { ...charged, number }, revenue: revenue.get(entry.id) ?? nothing() }
    }),
    more: rows.length > shown,
  }
}

/** What all who owe do together: `totalMinor` is `unpaid` and `openingMinor` less `heldMinor`. */
export type ClinicDebt = {
  totalMinor: bigint
  clients: number
  /** What is not paid of their invoices, by branch. */
  unpaid: Map<string, bigint>
  /** What is left of the debts they came with (ADR 0021). */
  openingMinor: bigint
  /** What they paid that no issued invoice has taken: held for the draft in a corrected one's place (#63). */
  heldMinor: bigint
  currency: CurrencyCode
}

/** What the clients who owe do, now. One statement reads it all, so a payment taken meanwhile is in every part or in none. */
export async function clinicDebt(): Promise<ClinicDebt> {
  const { db } = practiceContext()
  const owes = (clientId: AnyPgColumn) => sql`${clientId} in (select client_id from owing)`
  const { rows } = await db.execute<{
    part: 'total' | 'unpaid' | 'opening' | 'held'
    branch_id: string | null
    amount: string
    clients: number | null
  }>(sql`
    with owing as materialized (select client_id, balance_minor from client_balance where balance_minor > 0)
    select 'total' as part, null::uuid as branch_id, coalesce(sum(balance_minor), 0) as amount, count(*)::int as clients
      from owing
    union all
    select 'unpaid', ${invoice.locationId}, sum(${remainder}), null from ${invoice}
      where ${invoice.status} = 'issued' and ${owes(invoice.clientId)} group by ${invoice.locationId}
    union all
    select 'opening', null, coalesce(sum(${openingRemainder}), 0), null from ${ledgerEntry}
      where ${ledgerEntry.kind} = 'opening_balance' and ${owes(ledgerEntry.clientId)}
    union all
    select 'held', null, coalesce(sum(${paymentAllocation.amountMinor}), 0), null from ${paymentAllocation}
      join ${invoice} on ${invoice.id} = ${paymentAllocation.invoiceId}
      where ${invoice.status} = 'draft' and ${owes(invoice.clientId)}
    union all
    select 'held', null, coalesce(sum(${unused}), 0), null from ${payment}
      where ${payment.refundOfPaymentId} is null and ${owes(payment.clientId)}`)
  const inAll = (part: string) => rows.reduce((sum, row) => (row.part === part ? sum + BigInt(row.amount) : sum), 0n)
  return {
    totalMinor: inAll('total'),
    clients: rows.find(({ part }) => part === 'total')?.clients ?? 0,
    unpaid: new Map(
      rows.flatMap(({ part, branch_id, amount }) =>
        part === 'unpaid' && branch_id ? [[branch_id, BigInt(amount)] as const] : [],
      ),
    ),
    openingMinor: inAll('opening'),
    heldMinor: inAll('held'),
    currency: 'AZN',
  }
}
