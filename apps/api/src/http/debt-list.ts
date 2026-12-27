import { type DebtList, type DebtListPreview, leavesOut } from '@vetora/contracts'
import { clientsWithOpeningDebt } from '../modules/billing/index.js'
import { amountOf } from './import-cells.js'
import { clinicPeople, type ListOwner, ownerKeys, ownerOf, type People } from './list-owners.js'
import { previewKey } from './preview-key.js'

/**
 * What a clinic's own list of debts would do (spec #108, story 7; #111): each row's client found among the clinic's, by
 * the phone and the name, and what they owe, a client's rows added together. Nothing is written.
 */

type RowPlan = DebtListPreview['rows'][number]
type Problems = RowPlan['problems']

export type DebtListPlan = {
  preview: DebtListPreview
  debts: { clientId: string; amountMinor: bigint }[]
}

/** The clinic's client a row means: the one of its phone and name, or of its phone; with no phone, the one of its name. */
function debtorOf(owner: ListOwner, clinic: People<string>): { id: string; problems: Problems } | Problems {
  const keys = ownerKeys(owner)
  const same = keys.phone ? clinic.same(keys) : clinic.named(keys.name)
  if (same.length === 1 && same[0]) return { id: same[0], problems: [] }
  if (same.length > 1) return [{ field: 'ownerName', code: 'several' }]
  const near = clinic.atPhone(keys.phone)
  if (near.length > 1) return [{ field: 'ownerName', code: 'several' }]
  if (!near[0]) return [{ field: 'ownerName', code: 'not_found' }]
  return { id: near[0], problems: [{ field: 'ownerName', code: 'other_name' }] }
}

export async function planDebtList({ rows }: DebtList): Promise<DebtListPlan> {
  const { people: clinic, names } = await clinicPeople()
  const inDebt = await clientsWithOpeningDebt()
  const debts = new Map<string, bigint>()

  const planned = rows.map((row): RowPlan => {
    const amount = row.amount ? amountOf(row.amount) : undefined
    // A list of everybody has a nought for whoever owes nothing.
    if (amount === 0n) return { debt: null, client: null, problems: [] }
    const problems: Problems = []
    if (amount === undefined) problems.push({ field: 'amount', code: row.amount ? 'unreadable' : 'missing' })
    else if (amount < 0n) problems.push({ field: 'amount', code: 'below_zero' })

    const named = ownerOf(row)
    const found = 'problems' in named ? named.problems : debtorOf(named.owner, clinic)
    if (Array.isArray(found)) return { debt: null, client: null, problems: [...problems, ...found] }
    if (inDebt.has(found.id)) problems.push({ field: 'ownerName', code: 'has_debt' })
    if (amount === undefined || problems.some(leavesOut)) return { debt: null, client: null, problems }

    const before = debts.get(found.id)
    debts.set(found.id, (before ?? 0n) + amount)
    return {
      debt: before === undefined ? 'new' : 'repeated',
      client: found.problems.length > 0 ? (names.get(found.id) ?? null) : null,
      problems: found.problems,
    }
  })

  const totalMinor = [...debts.values()].reduce((sum, amount) => sum + amount, 0n)
  return {
    debts: [...debts].map(([clientId, amountMinor]) => ({ clientId, amountMinor })),
    preview: {
      // Whose debt each is, too: a namesake who came since would otherwise pass for the same preview.
      key: await previewKey({ rows, planned, debtors: [...debts.keys()] }),
      rows: planned,
      clients: debts.size,
      totalMinor: Number(totalMinor),
      currency: 'AZN',
    },
  }
}
