import { and, asc, eq, inArray, ne } from 'drizzle-orm'
import { z } from 'zod'
import { type CommandSession, withCommandSession } from '../../platform/db/command-session.js'
import { CURRENCY_CODES, MEDICINE_ROUTES, STOCK_UNITS, SUBSTANCE_UNITS } from '../../platform/db/domains.js'
import { ruleOf } from '../../platform/db/errors.js'
import { practiceContext } from '../../platform/request-context.js'
import { speciesIdsByCode } from '../patient/index.js'
import {
  type AmbiguousEntry,
  activeSchema,
  allOrNothing,
  entryNames,
  matchEntries,
  nameColumns,
  Refused,
} from './entries.js'
import { PRODUCT_KINDS, product, productSpeciesDose } from './schema.js'

/**
 * The products (spec #41, "Commands": load-products; stories 1 to 6; #42): loaded from a file by the operator, as
 * the migrator, every row audited as `migration:load-products`; the clinic keeps them in price-list.ts. Read by the visit page's
 * medication search in the request's transaction (#43), and by the dose calculator: a drug's concentration and its
 * usual doses for a species (#44).
 */

/** The usual and the maximum dose per kg for a species, and for one route when it is given. */
const doseEntry = z
  .strictObject({
    /** The species' code, as provisioning seeded it: dog, cat. */
    species: z.string().trim().min(1),
    route: z.enum(MEDICINE_ROUTES).optional(),
    defaultPerKg: z.number().positive(),
    maxPerKg: z.number().positive().optional(),
    unit: z.enum(SUBSTANCE_UNITS),
  })
  .refine((dose) => dose.maxPerKg === undefined || dose.maxPerKg >= dose.defaultPerKg, {
    path: ['maxPerKg'],
    message: 'not below the usual dose',
  })

/**
 * One product of the file. Strict, unlike a service: a misspelt optional field would otherwise load a medicine without
 * its maximum dose or its concentration and say nothing.
 */
const productEntry = z
  .strictObject({
    names: entryNames,
    kind: z.enum(PRODUCT_KINDS),
    stockUnit: z.enum(STOCK_UNITS),
    /** Stock units in a pack. */
    packSize: z.number().positive().optional(),
    /** As the label says it. */
    strength: z.string().trim().min(1).max(200).optional(),
    /** The active substance in one stock unit. */
    concentration: z.strictObject({ amount: z.number().positive(), unit: z.enum(SUBSTANCE_UNITS) }).optional(),
    isControlled: z.boolean(),
    requiresPrescription: z.boolean(),
    /** Per stock unit (IN-4). */
    priceMinor: z.int().nonnegative(),
    /** Below this many stock units on hand it is running low (#69); left out, the minimum on the list stays. */
    minStock: z.number().nonnegative().optional(),
    currency: z.enum(CURRENCY_CODES),
    doses: z
      .array(doseEntry)
      .refine(
        (doses) => new Set(doses.map((dose) => `${dose.species}/${dose.route ?? ''}`)).size === doses.length,
        'one dose per species and route',
      )
      .default([]),
  })
  .refine((entry) => entry.requiresPrescription || !entry.isControlled, {
    path: ['requiresPrescription'],
    message: 'a controlled product requires a prescription',
  })

/** The file `load-products` reads: a JSON array of products. */
export const productsFile = z.array(productEntry).min(1)

type ProductEntry = z.output<typeof productEntry>

type ProductsOutcome =
  /** Every entry is on the list, its doses with it: new ones added, changed ones updated, the rest as they were. */
  | { status: 'loaded'; added: number; updated: number; unchanged: number }
  /** The practice code names no active practice: nothing was written. */
  | { status: 'no-practice' }
  /** Which product an entry means cannot be told (matchEntries()): nothing was written. */
  | AmbiguousEntry
  /**
   * An entry changes the stock unit of a product that has lots or prescriptions, or whether it is controlled (a
   * register would start in the middle): nothing was written.
   */
  | { status: 'in-use'; entry: number }
  /** An entry has a dose for a species code the practice does not know: nothing was written. */
  | { status: 'unknown-species'; entry: number }

/**
 * Load a practice's products, all in one transaction, as loadServices() loads its services: each entry is matched to
 * the product with the same name in any language and updated, or added when none matches, and so is each of its doses
 * by species and route. The file is the word on what it describes, so an optional field it leaves out is emptied; the
 * names and the minimum it leaves out stay, and so do `active` and what the file cannot say (`sku`, `notes`). A product
 * or a dose missing from the file stays as it is.
 */
export async function loadProducts(options: {
  migratorUrl: string
  practiceCode: string
  products: readonly ProductEntry[]
}): Promise<ProductsOutcome> {
  const { products } = options
  return withCommandSession({ url: options.migratorUrl, command: 'load-products' }, async (session) => {
    const schema = await activeSchema(session, options.practiceCode)
    if (!schema) return { status: 'no-practice' }
    return allOrNothing<ProductsOutcome>(session, async () => {
      const speciesIds = await speciesIdsByCode(session, schema)
      const matches = await matchEntries(session, `${schema}.product`, products)
      const outcome = { status: 'loaded' as const, added: 0, updated: 0, unchanged: 0 }
      for (const [index, entry] of products.entries()) {
        const match = matches[index]
        const written = await writeProduct(session, schema, match, entry).catch((error: unknown) => {
          // What of a product in use the database freezes (freeze_product()).
          if (ruleOf(error) !== 'vetora.frozen_record') throw error
          throw new Refused<ProductsOutcome>({ status: 'in-use', entry: index })
        })
        let changed = written.changed
        for (const dose of entry.doses) {
          const speciesId = speciesIds.get(dose.species)
          if (!speciesId) throw new Refused<ProductsOutcome>({ status: 'unknown-species', entry: index })
          if (await writeDose(session, schema, written.id, speciesId, dose)) changed = true
        }
        if (!match) outcome.added += 1
        else if (changed) outcome.updated += 1
        else outcome.unchanged += 1
      }
      return outcome
    })
  })
}

/** Add the entry's product, or update the one it matched when it differs, so a rerun leaves version and audit alone. */
async function writeProduct(
  session: CommandSession,
  schema: string,
  match: string | undefined,
  entry: ProductEntry,
): Promise<{ id: string; changed: boolean }> {
  const values = [
    ...nameColumns(entry.names),
    entry.kind,
    entry.stockUnit,
    entry.packSize ?? null,
    entry.strength ?? null,
    entry.concentration?.amount ?? null,
    entry.concentration?.unit ?? null,
    entry.isControlled,
    entry.requiresPrescription,
    entry.priceMinor,
    entry.currency,
    entry.minStock ?? null,
  ]
  const columns = `name_az, name_ru, name_en, kind, stock_unit, pack_size, strength, concentration,
    concentration_unit, is_controlled, requires_prescription, current_price_minor, currency, min_stock`
  if (!match) {
    const added = await session.query<{ id: string }>(
      `insert into ${schema}.product (${columns})
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning id`,
      values,
    )
    const id = added.rows[0]?.id
    if (!id) throw new Error('the product is missing after its insert')
    return { id, changed: true }
  }
  const next = `coalesce($2, name_az), coalesce($3, name_ru), coalesce($4, name_en), $5::text, $6::text, $7::numeric,
    $8::text, $9::numeric, $10::text, $11::boolean, $12::boolean, $13::bigint, $14::text,
    coalesce($15::numeric, min_stock)`
  const updated = await session.query(
    `update ${schema}.product set (${columns}) = row(${next})
     where id = $1 and (${columns}) is distinct from (${next})`,
    [match, ...values],
  )
  return { id: match, changed: updated.rowCount === 1 }
}

/** Add or update the product's dose for a species and route; whether anything was written. */
async function writeDose(
  session: CommandSession,
  schema: string,
  productId: string,
  speciesId: string,
  dose: ProductEntry['doses'][number],
): Promise<boolean> {
  const written = await session.query(
    `insert into ${schema}.product_species_dose as d
       (product_id, species_id, route, default_dose_per_kg, max_dose_per_kg, dose_unit)
     values ($1, $2, $3, $4, $5, $6)
     on conflict on constraint product_species_dose_key do update
       set default_dose_per_kg = excluded.default_dose_per_kg, max_dose_per_kg = excluded.max_dose_per_kg,
           dose_unit = excluded.dose_unit, active = true
       where (d.default_dose_per_kg, d.max_dose_per_kg, d.dose_unit, d.active) is distinct from
             (excluded.default_dose_per_kg, excluded.max_dose_per_kg, excluded.dose_unit, true)`,
    [productId, speciesId, dose.route ?? null, dose.defaultPerKg, dose.maxPerKg ?? null, dose.unit],
  )
  return written.rowCount === 1
}

/** What a prescription needs of a product, and the search shows. */
const listed = {
  id: product.id,
  names: { az: product.nameAz, ru: product.nameRu, en: product.nameEn },
  kind: product.kind,
  stockUnit: product.stockUnit,
  packSize: product.packSize,
  strength: product.strength,
  isControlled: product.isControlled,
}

/** The active products, for the visit page's search (spec #41, "Contracts and routes"). */
export async function productList() {
  const { db } = practiceContext()
  return db.select(listed).from(product).where(eq(product.active, true)).orderBy(asc(product.id))
}

/** The active substance in one stock unit; null when the product has none, and its dose cannot be worked out (RX-5). */
const concentrationOf = (row: Pick<typeof product.$inferSelect, 'concentration' | 'concentrationUnit'>) =>
  row.concentration !== null && row.concentrationUnit !== null
    ? { amount: row.concentration, unit: row.concentrationUnit }
    : null

/** A drug's usual and maximum doses per kg for a species, one for each route or one for any (PT-3). */
export async function speciesDoses(productId: string, speciesId: string) {
  const { db } = practiceContext()
  return db
    .select({
      route: productSpeciesDose.route,
      usualPerKg: productSpeciesDose.defaultDosePerKg,
      maxPerKg: productSpeciesDose.maxDosePerKg,
      unit: productSpeciesDose.doseUnit,
    })
    .from(productSpeciesDose)
    .where(
      and(
        eq(productSpeciesDose.productId, productId),
        eq(productSpeciesDose.speciesId, speciesId),
        eq(productSpeciesDose.active, true),
      ),
    )
    .orderBy(asc(productSpeciesDose.id))
}

/** A drug about to be prescribed, with its concentration: undefined when there is no such product, it is no longer active, or it is no drug. */
export async function drugForLine(id: string) {
  const { db } = practiceContext()
  const [row] = await db
    .select({ ...listed, concentration: product.concentration, concentrationUnit: product.concentrationUnit })
    .from(product)
    .where(and(eq(product.id, id), eq(product.active, true), eq(product.kind, 'drug')))
  if (!row) return undefined
  const { concentrationUnit: _, ...drug } = row
  return { ...drug, concentration: concentrationOf(row) }
}

/** A product about to be given in the room, a drug or a consumable: undefined when there is none, it is no longer active, or it is for retail. */
export async function productToGive(id: string) {
  const { db } = practiceContext()
  const [row] = await db
    .select({
      kind: product.kind,
      stockUnit: product.stockUnit,
      concentration: product.concentration,
      concentrationUnit: product.concentrationUnit,
    })
    .from(product)
    .where(and(eq(product.id, id), eq(product.active, true), ne(product.kind, 'retail')))
  return row && { kind: row.kind, stockUnit: row.stockUnit, concentration: concentrationOf(row) }
}

/** A medicine about to be charged for, retired or not, with its price per stock unit now (spec 0002, "Value sourcing": Add an invoice line). */
export async function productForCharge(id: string) {
  const { db } = practiceContext()
  const [row] = await db.select().from(product).where(eq(product.id, id))
  if (!row) return undefined
  return { id: row.id, names: chargedNames(row), priceMinor: row.currentPriceMinor }
}

/** A product's names on an invoice, each with its strength, so an invoice tells two strengths of one medicine apart. */
export function chargedNames({
  nameAz,
  nameRu,
  nameEn,
  strength,
}: Pick<typeof product.$inferSelect, 'nameAz' | 'nameRu' | 'nameEn' | 'strength'>) {
  const named = (name: string | null) => (name && strength ? `${name} ${strength}` : name)
  return { az: named(nameAz), ru: named(nameRu), en: named(nameEn) }
}

/** The products by id, retired ones with them: what a prescription's lines name. */
export async function productsById(ids: readonly string[]) {
  const { db } = practiceContext()
  const rows =
    ids.length === 0
      ? []
      : await db
          .select(listed)
          .from(product)
          .where(inArray(product.id, [...ids]))
  return new Map(rows.map((row) => [row.id, row]))
}
