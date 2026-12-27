import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  BATCHES_SHOWN,
  Dashboard,
  isExpiring,
  Period,
  PracticeHeaders,
  PracticePath,
  REVENUE_ENTRIES_SHOWN,
  RevenueEntries,
  type Revenue as RevenueJson,
  type ShelfBatch,
} from '@vetora/contracts'
import { clinicDebt, paidByBranch, type Revenue, revenueByBranch, revenueEntries } from '../modules/billing/index.js'
import { clientNames } from '../modules/client/index.js'
import { branchNames } from '../modules/identity-access/index.js'
import { onShelves } from '../modules/inventory/index.js'
import { readPracticeToday } from '../platform/practice-day.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'
import { asTotals } from './till.js'

/**
 * The owner's daily view (spec #113, ADR 0022), of every branch whatever the request's location is (IN-5), for a manager:
 * what was invoiced and paid in a period, what is owed and what is on the shelves now (#114), and the entries of the
 * ledger the revenue is made of (#115). Nothing here writes, and every figure is counted when it is asked for.
 */

export const dashboardRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/dashboard',
  middleware: [practiceRoute('readDashboard')],
  summary: "The clinic's figures",
  description:
    'Of every branch: what it invoiced in a period less what it corrected, by what it was for; what it was paid, by method and as its till counts it; and, as they are now, what clients owe, what the stock cost, and the batches that expire soon, have expired or have no known cost.',
  request: { params: PracticePath, query: Period, headers: PracticeHeaders },
  responses: {
    200: { description: 'The figures', content: { 'application/json': { schema: Dashboard } } },
    ...refusals,
  },
})

export const revenueRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/dashboard/revenue',
  middleware: [practiceRoute('readDashboard')],
  summary: 'What the revenue is made of',
  description:
    'The invoices every branch issued in a period, and those it corrected, whose amounts are below zero, the newest first. All of them come to the revenue of the same period.',
  request: { params: PracticePath, query: Period, headers: PracticeHeaders },
  responses: {
    200: { description: 'The entries', content: { 'application/json': { schema: RevenueEntries } } },
    ...refusals,
  },
})

const asRevenue = (revenue?: Revenue): RevenueJson => ({
  servicesMinor: Number(revenue?.services ?? 0),
  medicinesMinor: Number(revenue?.medicines ?? 0),
  productsMinor: Number(revenue?.products ?? 0),
})

const sumCost = (batches: ShelfBatch[]) => batches.reduce((sum, { costMinor }) => sum + (costMinor ?? 0), 0)
const listed = (batches: ShelfBatch[]) => ({ count: batches.length, batches: batches.slice(0, BATCHES_SHOWN) })

export const getDashboard: RouteHandler<typeof dashboardRoute, Env> = async (c) => {
  const period = c.req.valid('query')
  const today = await readPracticeToday()
  const revenue = await revenueByBranch(period)
  const paid = await paidByBranch(period)
  const { unpaid, currency, clients, ...owed } = await clinicDebt()
  const shelves: ShelfBatch[] = (await onShelves()).map(({ costMinor, ...batch }) => ({
    ...batch,
    costMinor: costMinor === null ? null : Number(costMinor),
  }))
  const branches = (await branchNames()).flatMap(({ active, ...branch }) => {
    const [invoiced, taken, owedHere] = [revenue.get(branch.id), paid.get(branch.id), unpaid.get(branch.id)]
    const here = shelves.filter(({ branchId }) => branchId === branch.id)
    // One no longer in use has a row while it has anything to say.
    if (!active && !invoiced && !taken && !owedHere && here.length === 0) return []
    return {
      ...branch,
      revenue: asRevenue(invoiced),
      payments: asTotals(taken ?? { cash: 0n, card: 0n, transfer: 0n }),
      unpaidMinor: Number(owedHere ?? 0),
      stock: { costMinor: sumCost(here), expiredMinor: sumCost(here.filter(({ expiryOn }) => expiryOn < today)) },
    }
  })
  return c.json(
    {
      today,
      period,
      currency,
      branches,
      debt: {
        clients,
        totalMinor: Number(owed.totalMinor),
        openingMinor: Number(owed.openingMinor),
        heldMinor: Number(owed.heldMinor),
      },
      expiring: listed(shelves.filter(({ expiryOn }) => isExpiring(expiryOn, today))),
      uncosted: listed(shelves.filter(({ costMinor }) => costMinor === null)),
    },
    200,
  )
}

export const getRevenue: RouteHandler<typeof revenueRoute, Env> = async (c) => {
  const { entries, more } = await revenueEntries(c.req.valid('query'), REVENUE_ENTRIES_SHOWN)
  const clients = await clientNames([...new Set(entries.flatMap(({ clientId }) => clientId ?? []))])
  return c.json(
    {
      entries: entries.map(({ clientId, reverses, occurredAt, revenue, ...entry }) => ({
        ...entry,
        ...asRevenue(revenue),
        kind: reverses ? ('charge_reversal' as const) : ('charge' as const),
        occurredAt: occurredAt.toISOString(),
        client: clients.get(clientId ?? '') ?? null,
      })),
      more,
    },
    200,
  )
}
