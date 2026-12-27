import { asc, eq } from 'drizzle-orm'
import { LANG_CODES, type LangCode } from '../../platform/db/domains.js'
import { practiceSettings } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { asRead, holds } from '../../platform/rows.js'
import { lot, product, productSpeciesDose, service } from './schema.js'

/**
 * The price list as its manager keeps it (spec #100, stories 11 to 13; #105, #106; ADR 0020): the services and the
 * products with their doses, added, changed against the version that was read, and taken off with `active`, never
 * deleted (IN-6). A line keeps the names and the price it was added with, so nothing here touches an invoice (IN-4).
 */

type ServiceRow = typeof service.$inferSelect
type ProductRow = typeof product.$inferSelect
type DoseRow = typeof productSpeciesDose.$inferSelect

type Names = Record<LangCode, string | null>
type NewService = Pick<ServiceRow, 'category'> & { names: Names; priceMinor: number }
type NewProduct = Pick<
  ProductRow,
  'kind' | 'stockUnit' | 'packSize' | 'strength' | 'isControlled' | 'requiresPrescription' | 'minStock'
> & {
  names: Names
  /** The active substance in one stock unit. */
  concentration: { amount: number; unit: DoseRow['doseUnit'] } | null
  priceMinor: number
  /** The usual and the highest per kg, for a species by a route or by any (PT-3). */
  doses: (Pick<DoseRow, 'speciesId' | 'route'> & {
    usualPerKg: number
    maxPerKg: number | null
    unit: DoseRow['doseUnit']
  })[]
}
/** Whether it stays on the list. */
type Kept = { active: boolean }

type Named = { nameAz: string | null; nameRu: string | null; nameEn: string | null }

const namesOf = ({ nameAz, nameRu, nameEn }: Named): Names => ({ az: nameAz, ru: nameRu, en: nameEn })
const nameRow = ({ az, ru, en }: Names): Named => ({ nameAz: az, nameRu: ru, nameEn: en })

/** What refused a change: another entry has the name in that language, or the id is another entry. */
type Refused = { status: 'name-taken'; language: LangCode } | { status: 'taken' }
type Against = { id: string; version: number }

/**
 * The language in which another entry of the list, on it or taken off, has the same name: the two could not be told
 * apart, by a person or by a load from a file. Asked with the settings locked, so that two managers take turns.
 */
async function nameTaken(table: typeof service | typeof product, id: string, names: Names) {
  const { db } = practiceContext()
  await db.select({ id: practiceSettings.id }).from(practiceSettings).for('update')
  const rows = await db
    .select({ id: table.id, nameAz: table.nameAz, nameRu: table.nameRu, nameEn: table.nameEn })
    .from(table)
  const others = rows.filter((row) => row.id !== id).map(namesOf)
  return LANG_CODES.find((language) => {
    const name = names[language]
    return name !== null && others.some((other) => other[language] !== null && asRead(other[language]) === asRead(name))
  })
}

/** What the practice's prices are in (IN-4). */
async function practiceCurrency() {
  const [settings] = await practiceContext().db.select({ currency: practiceSettings.currency }).from(practiceSettings)
  if (!settings) throw new Error('the practice has no settings row to read its currency from')
  return settings.currency
}

/** Every service, those taken off the list too. */
export async function listedServices() {
  const rows = await practiceContext().db.select().from(service).orderBy(asc(service.id))
  return rows.map((row) => ({
    id: row.id,
    names: namesOf(row),
    category: row.category,
    priceMinor: row.priceMinor,
    currency: row.currency,
    active: row.active,
    version: row.version,
  }))
}

const serviceRow = ({ names, category, priceMinor }: NewService) => ({
  ...nameRow(names),
  category,
  priceMinor: BigInt(priceMinor),
})

/** Add a service. The same again changes nothing. */
export async function addService(id: string, input: NewService): Promise<{ status: 'saved' } | Refused> {
  const { db } = practiceContext()
  const language = await nameTaken(service, id, input.names)
  if (language) return { status: 'name-taken', language }
  const row = serviceRow(input)
  const added = await db
    .insert(service)
    .values({ id, ...row, currency: await practiceCurrency() })
    .onConflictDoNothing({ target: service.id })
    .returning({ id: service.id })
  if (added.length > 0) return { status: 'saved' }
  const [stored] = await db.select().from(service).where(eq(service.id, id))
  return { status: holds(stored, row) ? 'saved' : 'taken' }
}

/** Change a service for the lines added from now on, or take it off the list or put it back. */
export async function changeService(
  { id, version }: Against,
  { active, ...input }: NewService & Kept,
): Promise<{ status: 'saved' | 'missing' | 'stale' } | Refused> {
  const { db } = practiceContext()
  const language = await nameTaken(service, id, input.names)
  if (language) return { status: 'name-taken', language }
  const [stored] = await db.select({ version: service.version }).from(service).where(eq(service.id, id)).for('update')
  if (!stored) return { status: 'missing' }
  if (stored.version !== version) return { status: 'stale' }
  await db
    .update(service)
    .set({ ...serviceRow(input), active })
    .where(eq(service.id, id))
  return { status: 'saved' }
}

/** Every product with its doses, those taken off the list too, and whether it was ever received. */
export async function listedProducts() {
  const { db } = practiceContext()
  const rows = await db.select().from(product).orderBy(asc(product.id))
  const doses = await db
    .select()
    .from(productSpeciesDose)
    .where(eq(productSpeciesDose.active, true))
    .orderBy(asc(productSpeciesDose.id))
  const received = new Set((await db.selectDistinct({ id: lot.productId }).from(lot)).map(({ id }) => id))
  return rows.map((row) => ({
    id: row.id,
    names: namesOf(row),
    kind: row.kind,
    stockUnit: row.stockUnit,
    packSize: row.packSize,
    strength: row.strength,
    concentration:
      row.concentration !== null && row.concentrationUnit !== null
        ? { amount: row.concentration, unit: row.concentrationUnit }
        : null,
    isControlled: row.isControlled,
    requiresPrescription: row.requiresPrescription,
    priceMinor: row.currentPriceMinor,
    currency: row.currency,
    minStock: row.minStock,
    active: row.active,
    version: row.version,
    received: received.has(row.id),
    doses: doses
      .filter(({ productId }) => productId === row.id)
      .map((dose) => ({
        speciesId: dose.speciesId,
        route: dose.route,
        usualPerKg: dose.defaultDosePerKg,
        maxPerKg: dose.maxDosePerKg,
        unit: dose.doseUnit,
      })),
  }))
}

const productRow = ({ names, concentration, priceMinor, doses: _, ...input }: NewProduct) => ({
  ...input,
  ...nameRow(names),
  concentration: concentration?.amount ?? null,
  concentrationUnit: concentration?.unit ?? null,
  currentPriceMinor: BigInt(priceMinor),
})

type Dose = NewProduct['doses'][number]
const isFor =
  (dose: Dose) =>
  (row: typeof productSpeciesDose.$inferSelect): boolean =>
    row.speciesId === dose.speciesId && row.route === dose.route
const doseRow = ({ usualPerKg, maxPerKg, unit }: Dose) => ({
  defaultDosePerKg: usualPerKg,
  maxDosePerKg: maxPerKg,
  doseUnit: unit,
  active: true,
})
const dosesOf = (productId: string) =>
  practiceContext().db.select().from(productSpeciesDose).where(eq(productSpeciesDose.productId, productId))

/** Whether a product has these doses and no others. */
async function hasDoses(productId: string, doses: Dose[]): Promise<boolean> {
  const inUse = (await dosesOf(productId)).filter(({ active }) => active)
  return inUse.length === doses.length && doses.every((dose) => holds(inUse.find(isFor(dose)), doseRow(dose)))
}

/** Keep these doses of a product and no others; one left as it was is not written, and one taken off stays, unused. */
async function keepDoses(productId: string, doses: Dose[]): Promise<void> {
  const { db } = practiceContext()
  const stored = await dosesOf(productId)
  for (const dose of doses) {
    const row = doseRow(dose)
    const before = stored.find(isFor(dose))
    if (!before) {
      await db.insert(productSpeciesDose).values({ productId, speciesId: dose.speciesId, route: dose.route, ...row })
    } else if (!holds(before, row)) {
      await db.update(productSpeciesDose).set(row).where(eq(productSpeciesDose.id, before.id))
    }
  }
  for (const row of stored.filter((one) => one.active && !doses.some((dose) => isFor(dose)(one)))) {
    await db.update(productSpeciesDose).set({ active: false }).where(eq(productSpeciesDose.id, row.id))
  }
}

/** Add a product with its doses, whose species are there. The same again changes nothing. */
export async function addProduct(id: string, input: NewProduct): Promise<{ status: 'saved' } | Refused> {
  const { db } = practiceContext()
  const language = await nameTaken(product, id, input.names)
  if (language) return { status: 'name-taken', language }
  const row = productRow(input)
  const added = await db
    .insert(product)
    .values({ id, ...row, currency: await practiceCurrency() })
    .onConflictDoNothing({ target: product.id })
    .returning({ id: product.id })
  if (added.length === 0) {
    const [stored] = await db.select().from(product).where(eq(product.id, id))
    return holds(stored, row) && (await hasDoses(id, input.doses)) ? { status: 'saved' } : { status: 'taken' }
  }
  await keepDoses(id, input.doses)
  return { status: 'saved' }
}

/**
 * Change a product for the lines and doses from now on, or take it off the list or put it back. Of one in use, the
 * database refuses another stock unit, and a change to whether it is controlled (freeze_product()).
 */
export async function changeProduct(
  { id, version }: Against,
  { active, ...input }: NewProduct & Kept,
): Promise<{ status: 'saved' | 'missing' | 'stale' } | Refused> {
  const { db } = practiceContext()
  const language = await nameTaken(product, id, input.names)
  if (language) return { status: 'name-taken', language }
  const [stored] = await db.select({ version: product.version }).from(product).where(eq(product.id, id)).for('update')
  if (!stored) return { status: 'missing' }
  if (stored.version !== version) return { status: 'stale' }
  // Written even when only a dose changes, so that the version covers the doses.
  await db
    .update(product)
    .set({ ...productRow(input), active })
    .where(eq(product.id, id))
  await keepDoses(id, input.doses)
  return { status: 'saved' }
}
