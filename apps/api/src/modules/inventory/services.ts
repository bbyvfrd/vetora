import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { withCommandSession } from '../../platform/db/command-session.js'
import { CURRENCY_CODES, type CurrencyCode } from '../../platform/db/domains.js'
import { practiceContext } from '../../platform/request-context.js'
import { type AmbiguousEntry, activeSchema, allOrNothing, entryNames, matchEntries, nameColumns } from './entries.js'
import { SERVICE_CATEGORIES, service } from './schema.js'

/**
 * The price list (spec #18, "Commands": load-services; stories 18 and 57; #25): loaded from a file by the operator,
 * kept by the clinic in price-list.ts, read by the visit page's search, and priced into an invoice line by billing. Loading runs
 * as the migrator, every row audited as `migration:load-services`; reading runs in the request's transaction
 * (practiceContext()).
 */

/**
 * One service of the file: its names in the three languages (at least one, as the table requires), its category, and
 * its price in minor units with the currency (IN-4).
 */
export const serviceEntry = z.object({
  names: entryNames,
  category: z.enum(SERVICE_CATEGORIES),
  priceMinor: z.int().nonnegative(),
  currency: z.enum(CURRENCY_CODES),
})

/** The file `load-services` reads: a JSON array of services. */
export const servicesFile = z.array(serviceEntry).min(1)

export type ServiceEntry = z.output<typeof serviceEntry>

export type LoadOutcome =
  /** Every entry is on the list: new ones added, changed ones updated, the rest as they were. */
  | { status: 'loaded'; added: number; updated: number; unchanged: number }
  /** The practice code names no active practice: nothing was written. */
  | { status: 'no-practice' }
  /**
   * An entry shares a name with an earlier one of the file, or the services on the list do not tell which one it means:
   * nothing was written.
   */
  | AmbiguousEntry

/**
 * Load a practice's price list (story 18): each entry is matched to the service with the same name in any of the
 * three languages, letter case aside, and updated (its names where the file gives them, its category and price), or
 * added when none matches, all in one transaction. So a rerun of one file changes nothing, a changed price updates its
 * row, and no service is ever doubled; lines already on invoices keep the price they snapshotted. A service missing
 * from the file stays as it is, and so does `active`, which the clinic sets (#105).
 */
export async function loadServices(options: {
  migratorUrl: string
  practiceCode: string
  services: readonly ServiceEntry[]
}): Promise<LoadOutcome> {
  const { services } = options
  return withCommandSession({ url: options.migratorUrl, command: 'load-services' }, async (session) => {
    const schema = await activeSchema(session, options.practiceCode)
    if (!schema) return { status: 'no-practice' }
    const table = `${schema}.service`
    return allOrNothing<LoadOutcome>(session, async () => {
      const matches = await matchEntries(session, table, services)
      const outcome = { status: 'loaded' as const, added: 0, updated: 0, unchanged: 0 }
      for (const [index, entry] of services.entries()) {
        const id = matches[index]
        const values = [...nameColumns(entry.names), entry.category, entry.priceMinor, entry.currency]
        if (!id) {
          await session.query(
            `insert into ${table} (name_az, name_ru, name_en, category, price_minor, currency)
             values ($1, $2, $3, $4, $5, $6)`,
            values,
          )
          outcome.added += 1
          continue
        }
        // Only a row that differs is written, so a rerun leaves the version and the audit log as they were.
        const changed = await session.query(
          `update ${table}
           set name_az = coalesce($2, name_az), name_ru = coalesce($3, name_ru), name_en = coalesce($4, name_en),
               category = $5, price_minor = $6, currency = $7
           where id = $1
             and (name_az, name_ru, name_en, category, price_minor, currency) is distinct from
                 (coalesce($2, name_az), coalesce($3, name_ru), coalesce($4, name_en), $5::text, $6::bigint, $7::text)`,
          [id, ...values],
        )
        if (changed.rowCount === 1) outcome.updated += 1
        else outcome.unchanged += 1
      }
      return outcome
    })
  })
}

/** A service as the visit page's search shows it: its names, its category and its price. */
export type PricedService = {
  id: string
  names: { az: string | null; ru: string | null; en: string | null }
  category: (typeof SERVICE_CATEGORIES)[number]
  priceMinor: bigint
  currency: CurrencyCode
}

const pricedColumns = {
  id: service.id,
  nameAz: service.nameAz,
  nameRu: service.nameRu,
  nameEn: service.nameEn,
  category: service.category,
  priceMinor: service.priceMinor,
  currency: service.currency,
}

type ServiceRow = Omit<PricedService, 'names'> & { nameAz: string | null; nameRu: string | null; nameEn: string | null }

const priced = ({ nameAz, nameRu, nameEn, ...row }: ServiceRow): PricedService => ({
  ...row,
  names: { az: nameAz, ru: nameRu, en: nameEn },
})

/** The services on the price list that are active (story 57: searched by name in the person's language). */
export async function priceList(): Promise<PricedService[]> {
  const { db } = practiceContext()
  const rows = await db.select(pricedColumns).from(service).where(eq(service.active, true)).orderBy(asc(service.id))
  return rows.map(priced)
}

/**
 * A service an invoice line is about to snapshot (spec 0002, "Value sourcing": Add an invoice line): its three names
 * and its price now; undefined when there is no such service or it is no longer active.
 */
export async function serviceForLine(id: string): Promise<PricedService | undefined> {
  const { db } = practiceContext()
  const [row] = await db
    .select(pricedColumns)
    .from(service)
    .where(and(eq(service.id, id), eq(service.active, true)))
  return row ? priced(row) : undefined
}
