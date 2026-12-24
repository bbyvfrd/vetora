import { z } from 'zod'
import { PRACTICE_CODE } from '../../platform/auth/names.js'
import { type CommandSession, quoteIdentifier } from '../../platform/db/command-session.js'
import { LANG_CODES } from '../../platform/db/domains.js'

/**
 * What the lists loaded from a file share, the price list (services.ts) and the products (products.ts): an entry's
 * names in the three languages, by which it is matched to the row it means, and the practice it is loaded into.
 */

/** A name on a list, in one language. */
const EntryName = z.string().trim().min(1).max(200)

/** An entry's names in the three languages, at least one, as the tables require. */
export const entryNames = z
  .object({ az: EntryName.optional(), ru: EntryName.optional(), en: EntryName.optional() })
  .refine((names) => Boolean(names.az ?? names.ru ?? names.en), 'at least one name')

export type EntryNames = z.output<typeof entryNames>

/** The arguments of a load, validated. */
export const loadInput = z.object({
  practiceCode: z.string().regex(PRACTICE_CODE, 'a practice code such as alfa'),
})

/** Whether two entries mean the same thing: the same name in any one language, letter case aside. */
const sameNames = (a: EntryNames, b: EntryNames) =>
  LANG_CODES.some((language) => {
    const left = a[language]
    const right = b[language]
    return left !== undefined && right !== undefined && left.toLowerCase() === right.toLowerCase()
  })

/** An entry's names as the three name columns take them, az, ru, en. */
export const nameColumns = (names: EntryNames) => [names.az ?? null, names.ru ?? null, names.en ?? null]

/** An entry whose row cannot be told (counted from 0), as both loads answer it. */
export type AmbiguousEntry = { status: 'ambiguous'; entry: number }

/**
 * The row of `table` each entry means, the one with the same name in any language, letter case aside, or undefined
 * for a new one. Read before the first write, so a name one entry changes cannot hide its row from the next. Refuses
 * an entry that shares a name with an earlier one, that matches two rows, or whose row an earlier entry matched.
 */
export async function matchEntries(
  session: CommandSession,
  table: string,
  entries: readonly { names: EntryNames }[],
): Promise<(string | undefined)[]> {
  const matches: (string | undefined)[] = []
  for (const [index, { names }] of entries.entries()) {
    const found = await session.query<{ id: string }>(
      `select id from ${table}
       where lower(name_az) = lower($1) or lower(name_ru) = lower($2) or lower(name_en) = lower($3)`,
      nameColumns(names),
    )
    const id = found.rows[0]?.id
    const repeated = entries.slice(0, index).some((earlier) => sameNames(earlier.names, names))
    if (repeated || found.rows.length > 1 || (id && matches.includes(id))) {
      throw new Refused<AmbiguousEntry>({ status: 'ambiguous', entry: index })
    }
    matches.push(id)
  }
  return matches
}

/** The schema of the active practice with this code, quoted, or undefined when there is none. */
export async function activeSchema(session: CommandSession, practiceCode: string): Promise<string | undefined> {
  const registry = await session.query<{ schema_name: string }>(
    `select schema_name from control.practice where slug = $1 and status = 'active'`,
    [practiceCode],
  )
  const schema = registry.rows[0]?.schema_name
  return schema && quoteIdentifier(schema)
}

/** Thrown inside a command's transaction to roll it back, carrying the outcome the command then returns. */
export class Refused<Outcome> extends Error {
  constructor(readonly outcome: Outcome) {
    super('refused')
  }
}

/** Run `work` in one transaction; a refusal thrown inside it rolls everything back and is the outcome. */
export async function allOrNothing<Outcome>(session: CommandSession, work: () => Promise<Outcome>): Promise<Outcome> {
  try {
    return await session.transaction(work)
  } catch (error) {
    if (error instanceof Refused) return error.outcome as Outcome
    throw error
  }
}
