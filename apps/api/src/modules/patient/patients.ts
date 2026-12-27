import { and, asc, eq, gt, inArray, isNull, lte, or } from 'drizzle-orm'
import type { CommandSession } from '../../platform/db/command-session.js'
import type { LangCode } from '../../platform/db/domains.js'
import { violatedKeyOf } from '../../platform/db/errors.js'
import { practiceToday } from '../../platform/db/platform-tables.js'
import { readPracticeToday } from '../../platform/practice-day.js'
import { practiceContext } from '../../platform/request-context.js'
import { alertsOf } from './alerts.js'
import { breed, type LIFE_STATUSES, ownership, patient, type SEXES, species } from './schema.js'

/**
 * The Patient module's work for a request (spec #18, "Tables": the patient module; #21): the species with their breeds,
 * a breed added inline, a patient registered with its owner from the practice's today, and the patients a client
 * currently owns. Everything runs in the request's transaction (practiceContext()), as the actor, but
 * speciesIdsByCode(), which reads on a command's session (#42).
 */

type BreedNames = { az: string | null; ru: string | null; en: string | null }

/** A breed's names, at least one of them present. */
export const breedNamesOf = (row: {
  nameAz: string | null
  nameRu: string | null
  nameEn: string | null
}): BreedNames => ({
  az: row.nameAz,
  ru: row.nameRu,
  en: row.nameEn,
})

/** A species' three names. */
export const speciesNamesOf = (row: { nameAz: string; nameRu: string; nameEn: string }) => ({
  az: row.nameAz,
  ru: row.nameRu,
  en: row.nameEn,
})

/** The id of each species by its code, in the practice whose (quoted) schema is given: for a command's file (#42). */
export async function speciesIdsByCode(session: CommandSession, schema: string): Promise<Map<string, string>> {
  const found = await session.query<{ id: string; code: string }>(`select id, code from ${schema}.species`)
  return new Map(found.rows.map((row) => [row.code, row.id]))
}

/** Every species in its order, each with its active breeds. */
export async function listSpecies() {
  const { db } = practiceContext()
  const rows = await db.select().from(species).orderBy(asc(species.sort), asc(species.code))
  const breeds = await db
    .select()
    .from(breed)
    .where(eq(breed.active, true))
    .orderBy(asc(breed.nameRu), asc(breed.nameAz), asc(breed.nameEn))
  return rows.map((row) => ({
    id: row.id,
    code: row.code,
    name: speciesNamesOf(row),
    clinicallySupported: row.clinicallySupported,
    breeds: breeds
      .filter((item) => item.speciesId === row.id)
      .map((item) => ({ id: item.id, name: breedNamesOf(item) })),
  }))
}

export type BreedInput = { id: string; speciesId: string; language: LangCode; name: string }

export type BreedOutcome =
  | { status: 'created' | 'existing'; breed: { id: string; speciesId: string; name: BreedNames } }
  | { status: 'no-species' }
  /** The species already has a breed of this Russian name (spec 0002: unique per species and Russian name). */
  | { status: 'name-taken' }

/** Add a breed with one name in `language`; the same id again answers the breed as it stands and changes nothing. */
export async function addBreed(input: BreedInput): Promise<BreedOutcome> {
  const { db } = practiceContext()
  const [stored] = await db.select().from(breed).where(eq(breed.id, input.id))
  if (stored)
    return { status: 'existing', breed: { id: stored.id, speciesId: stored.speciesId, name: breedNamesOf(stored) } }
  const [known] = await db.select({ id: species.id }).from(species).where(eq(species.id, input.speciesId))
  if (!known) return { status: 'no-species' }
  try {
    const [created] = await db
      .insert(breed)
      .values({
        id: input.id,
        speciesId: input.speciesId,
        nameAz: input.language === 'az' ? input.name : null,
        nameRu: input.language === 'ru' ? input.name : null,
        nameEn: input.language === 'en' ? input.name : null,
      })
      .returning()
    if (!created) throw new Error('breed insert returned no row')
    return { status: 'created', breed: { id: created.id, speciesId: created.speciesId, name: breedNamesOf(created) } }
  } catch (error) {
    if (violatedKeyOf(error) === 'breed_species_name_ru_idx') return { status: 'name-taken' }
    throw error
  }
}

/** What is known of the animal itself. */
export type PatientDetails = {
  name: string
  speciesId: string
  breedId?: string | null
  sex: (typeof SEXES)[number]
  birthDate?: string | null
  birthDateIsEstimate: boolean
  isNeutered: boolean
  colour?: string | null
  microchipNumber?: string | null
}

/** Why the details cannot stand. */
export type PatientRefusal = 'microchip-taken' | 'birth-date-in-future' | 'no-species' | 'no-breed'

/** What stands in the way of the details but the microchip, which its index tells when they are written. */
export async function detailsRefusal(details: PatientDetails): Promise<PatientRefusal | undefined> {
  const { db } = practiceContext()
  if (details.birthDate && details.birthDate > (await readPracticeToday())) return 'birth-date-in-future'
  const [known] = await db.select({ id: species.id }).from(species).where(eq(species.id, details.speciesId))
  if (!known) return 'no-species'
  if (!details.breedId) return undefined
  const [ofSpecies] = await db
    .select({ id: breed.id })
    .from(breed)
    .where(and(eq(breed.id, details.breedId), eq(breed.speciesId, details.speciesId)))
  return ofSpecies ? undefined : 'no-breed'
}

/** The details as the row holds them, blank as none. */
export const detailsRow = (details: PatientDetails) => ({
  name: details.name,
  speciesId: details.speciesId,
  breedId: details.breedId || null,
  sex: details.sex,
  birthDate: details.birthDate || null,
  birthDateIsEstimate: Boolean(details.birthDate) && details.birthDateIsEstimate,
  isNeutered: details.isNeutered,
  colour: details.colour || null,
  microchipNumber: details.microchipNumber || null,
})

export type PatientInput = PatientDetails & {
  id: string
  /** The client who owns the patient from the practice's today. */
  ownerId: string
}

export type PatientOutcome =
  /** Written now, with its owner row; or already there, owned by that client (a retry). */
  | 'created'
  | 'existing'
  /** The id names a patient the client does not own now. */
  | 'not-owned'
  | PatientRefusal

/**
 * Register a patient and its owner row from the practice's today (spec #18, "Tables": registering a patient writes its
 * owner row from today), in the request's transaction. The same id again changes nothing.
 */
export async function registerPatient(input: PatientInput): Promise<PatientOutcome> {
  const { db } = practiceContext()
  const [existing] = await db.select({ id: patient.id }).from(patient).where(eq(patient.id, input.id))
  if (existing) return (await ownsPatient(input.ownerId, input.id)) ? 'existing' : 'not-owned'
  const refusal = await detailsRefusal(input)
  if (refusal) return refusal
  try {
    await db.insert(patient).values({ id: input.id, ...detailsRow(input) })
  } catch (error) {
    if (violatedKeyOf(error) === 'patient_microchip_number_idx') return 'microchip-taken'
    throw error
  }
  await db.insert(ownership).values({
    patientId: input.id,
    clientId: input.ownerId,
    role: 'owner',
    validFrom: practiceToday(),
  })
  return 'created'
}

/** The owner rows that hold today: started, and not yet ended. */
export const ownsToday = () =>
  and(
    eq(ownership.role, 'owner'),
    lte(ownership.validFrom, practiceToday()),
    or(isNull(ownership.validTo), gt(ownership.validTo, practiceToday())),
  )

/**
 * Whether the client can book the patient or bring them in today: they own them, and the patient is alive (PT-4). Held
 * until the request ends: a new owner or a death recorded meanwhile waits, and finds what was booked (PT-1).
 */
export async function mayBring(clientId: string, patientId: string): Promise<'yes' | 'not-owned' | 'deceased'> {
  const { db } = practiceContext()
  const [held] = await db
    .select({ lifeStatus: patient.lifeStatus })
    .from(patient)
    .where(eq(patient.id, patientId))
    .for('share')
  if (!held || !(await ownsPatient(clientId, patientId))) return 'not-owned'
  return held.lifeStatus === 'alive' ? 'yes' : 'deceased'
}

/** A patient held until the request ends, for what follows from all that was given to them (#91); undefined when there is none. */
export async function holdPatient(
  id: string,
): Promise<{ id: string; speciesId: string; birthDate: string | null } | undefined> {
  const { db } = practiceContext()
  const [row] = await db
    .select({ id: patient.id, speciesId: patient.speciesId, birthDate: patient.birthDate })
    .from(patient)
    .where(eq(patient.id, id))
    .for('no key update')
  return row
}

/** Whether no death of the patient is recorded: nobody books or checks in the dead (PT-4). */
export async function isAlive(patientId: string): Promise<boolean> {
  const { db } = practiceContext()
  const [row] = await db.select({ lifeStatus: patient.lifeStatus }).from(patient).where(eq(patient.id, patientId))
  return row?.lifeStatus === 'alive'
}

/** Whether the client is the patient's owner today. */
async function ownsPatient(clientId: string, patientId: string): Promise<boolean> {
  const { db } = practiceContext()
  const [row] = await db
    .select({ id: ownership.id })
    .from(ownership)
    .where(and(eq(ownership.patientId, patientId), eq(ownership.clientId, clientId), ownsToday()))
  return row !== undefined
}

export type OwnedPatient = {
  id: string
  name: string
  speciesId: string
  breedId: string | null
  sex: (typeof SEXES)[number]
  lifeStatus: (typeof LIFE_STATUSES)[number]
}

/** Whether there is such a species. */
export async function isSpecies(id: string): Promise<boolean> {
  const { db } = practiceContext()
  const [row] = await db.select({ id: species.id }).from(species).where(eq(species.id, id))
  return row !== undefined
}

/** A patient's species, which the dose calculator's usual dose is for (#44); undefined when there is no such patient. */
export async function speciesOf(patientId: string): Promise<string | undefined> {
  const { db } = practiceContext()
  const [row] = await db.select({ speciesId: patient.speciesId }).from(patient).where(eq(patient.id, patientId))
  return row?.speciesId
}

/** What a patient header shows of a patient (#22): its name, species and breed names, sex, neuter state and birth date, and the alerts that stand (#84). */
export async function patientCard(id: string) {
  const { db } = practiceContext()
  const [row] = await db
    .select({ patient, species, breed })
    .from(patient)
    .innerJoin(species, eq(species.id, patient.speciesId))
    .leftJoin(breed, eq(breed.id, patient.breedId))
    .where(eq(patient.id, id))
  if (!row) return undefined
  return {
    id: row.patient.id,
    name: row.patient.name,
    species: speciesNamesOf(row.species),
    breed: row.breed ? breedNamesOf(row.breed) : null,
    sex: row.patient.sex,
    isNeutered: row.patient.isNeutered,
    birthDate: row.patient.birthDate,
    birthDateIsEstimate: row.patient.birthDateIsEstimate,
    alerts: (await alertsOf([id])).get(id) ?? [],
  }
}

/** The patients' names by id (#22: the rows of Visits today). */
export async function patientNames(ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const { db } = practiceContext()
  const rows = await db
    .select({ id: patient.id, name: patient.name })
    .from(patient)
    .where(inArray(patient.id, [...ids]))
  return new Map(rows.map((row) => [row.id, row.name]))
}

/**
 * The active patients each client owns today, by client id, in the order they were registered: the living ones, who can
 * be booked and seen, or the dead too (#85: the client's page).
 */
export async function patientsOwnedBy(
  clientIds: readonly string[],
  { deadToo = false } = {},
): Promise<Map<string, OwnedPatient[]>> {
  const owned = new Map<string, OwnedPatient[]>()
  if (clientIds.length === 0) return owned
  const { db } = practiceContext()
  const rows = await db
    .select({
      clientId: ownership.clientId,
      id: patient.id,
      name: patient.name,
      speciesId: patient.speciesId,
      breedId: patient.breedId,
      sex: patient.sex,
      lifeStatus: patient.lifeStatus,
    })
    .from(ownership)
    .innerJoin(patient, eq(patient.id, ownership.patientId))
    .where(
      and(
        inArray(ownership.clientId, [...clientIds]),
        ownsToday(),
        eq(patient.status, 'active'),
        deadToo ? undefined : eq(patient.lifeStatus, 'alive'),
      ),
    )
    .orderBy(asc(patient.createdAt), asc(patient.id))
  for (const { clientId, ...row } of rows) owned.set(clientId, [...(owned.get(clientId) ?? []), row])
  return owned
}
