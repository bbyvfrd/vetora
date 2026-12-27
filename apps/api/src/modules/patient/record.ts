import { and, desc, eq, isNotNull, sql } from 'drizzle-orm'
import { violatedKeyOf } from '../../platform/db/errors.js'
import { practiceToday } from '../../platform/db/platform-tables.js'
import { readPracticeToday } from '../../platform/practice-day.js'
import { practiceContext } from '../../platform/request-context.js'
import {
  breedNamesOf,
  detailsRefusal,
  detailsRow,
  ownsToday,
  type PatientDetails,
  type PatientRefusal,
  speciesNamesOf,
} from './patients.js'
import { breed, ownership, patient, species } from './schema.js'

/**
 * One patient's own row and its owners (spec #83, stories 6 to 8; #84, #85): read in full, corrected, given a new owner
 * (PT-1), recorded as dead and as alive again (PT-4). A change is made against the version the person read.
 */

/** Everything the patient's own row says, dead or alive; undefined when there is no such patient. */
export async function readPatient(id: string) {
  const { db } = practiceContext()
  const [row] = await db
    .select({ patient, species, breed })
    .from(patient)
    .innerJoin(species, eq(species.id, patient.speciesId))
    .leftJoin(breed, eq(breed.id, patient.breedId))
    .where(eq(patient.id, id))
  if (!row) return undefined
  const { patient: animal } = row
  return {
    id: animal.id,
    version: animal.version,
    name: animal.name,
    speciesId: animal.speciesId,
    species: speciesNamesOf(row.species),
    breedId: animal.breedId,
    breed: row.breed ? breedNamesOf(row.breed) : null,
    sex: animal.sex,
    isNeutered: animal.isNeutered,
    birthDate: animal.birthDate,
    birthDateIsEstimate: animal.birthDateIsEstimate,
    colour: animal.colour,
    microchipNumber: animal.microchipNumber,
    passportNumber: animal.passportNumber,
    notes: animal.notes,
    lifeStatus: animal.lifeStatus,
    deceasedOn: animal.deceasedOn,
  }
}

/** Who owns the patient today and since when, and who did before, the latest first; a period of no days was a mistake. */
export async function ownersOf(patientId: string) {
  const { db } = practiceContext()
  const period = { clientId: ownership.clientId, from: ownership.validFrom, to: ownership.validTo }
  const [owner] = await db
    .select(period)
    .from(ownership)
    .where(and(eq(ownership.patientId, patientId), ownsToday()))
  const earlier = await db
    .select(period)
    .from(ownership)
    .where(
      and(
        eq(ownership.patientId, patientId),
        eq(ownership.role, 'owner'),
        isNotNull(ownership.validTo),
        sql`${ownership.validTo} <= ${practiceToday()}`,
        sql`${ownership.validTo} > ${ownership.validFrom}`,
      ),
    )
    .orderBy(desc(ownership.validFrom))
  return { owner, earlier: earlier.flatMap(({ to, ...rest }) => (to ? [{ ...rest, to }] : [])) }
}

/**
 * Lock a patient for a change against a version. NO KEY UPDATE and not UPDATE, which every new row that names the
 * patient would wait for.
 */
async function lockPatient(id: string, version: number) {
  const { db } = practiceContext()
  const [row] = await db
    .select({ version: patient.version, birthDate: patient.birthDate, deceasedOn: patient.deceasedOn })
    .from(patient)
    .where(eq(patient.id, id))
    .for('no key update')
  if (!row) return 'missing'
  return row.version === version ? row : 'stale'
}

type Against = { id: string; version: number }
export type PatientChange = 'changed' | 'missing' | 'stale'

/** Correct what is known of a patient. */
export async function changeDetails(
  { id, version }: Against,
  details: PatientDetails & { passportNumber?: string | null; notes?: string | null },
): Promise<PatientChange | PatientRefusal | 'born-after-death'> {
  const locked = await lockPatient(id, version)
  if (typeof locked === 'string') return locked
  if (details.birthDate && locked.deceasedOn && details.birthDate > locked.deceasedOn) return 'born-after-death'
  const refusal = await detailsRefusal(details)
  if (refusal) return refusal
  const { db } = practiceContext()
  try {
    await db
      .update(patient)
      .set({
        ...detailsRow(details),
        passportNumber: details.passportNumber || null,
        notes: details.notes || null,
      })
      .where(eq(patient.id, id))
  } catch (error) {
    if (violatedKeyOf(error) === 'patient_microchip_number_idx') return 'microchip-taken'
    throw error
  }
  return 'changed'
}

/** Record that the patient died on a day, or, with none, that they are alive after all (PT-4). */
export async function changeLife(
  { id, version }: Against,
  deceasedOn: string | null,
): Promise<PatientChange | 'in-future' | 'before-birth'> {
  const locked = await lockPatient(id, version)
  if (typeof locked === 'string') return locked
  if (deceasedOn && locked.birthDate && deceasedOn < locked.birthDate) return 'before-birth'
  if (deceasedOn && deceasedOn > (await readPracticeToday())) return 'in-future'
  const { db } = practiceContext()
  await db
    .update(patient)
    .set({ lifeStatus: deceasedOn ? 'deceased' : 'alive', deceasedOn })
    .where(eq(patient.id, id))
  return 'changed'
}

/**
 * Give the patient a new owner from today, the period of `insteadOf`, whom the person read as its owner, ending today
 * (PT-1). The same change again finds its period there and is `existing`.
 */
export async function changeOwner(input: {
  ownershipId: string
  patientId: string
  clientId: string
  insteadOf: string | null
}): Promise<'changed' | 'existing' | 'missing' | 'taken' | 'same' | 'other-owner'> {
  const { ownershipId, patientId, clientId, insteadOf } = input
  const { db } = practiceContext()
  const [animal] = await db
    .select({ id: patient.id })
    .from(patient)
    .where(eq(patient.id, patientId))
    .for('no key update')
  if (!animal) return 'missing'
  const [stored] = await db.select().from(ownership).where(eq(ownership.id, ownershipId))
  if (stored) return stored.patientId === patientId && stored.clientId === clientId ? 'existing' : 'taken'
  const [current] = await db
    .select({ id: ownership.id, clientId: ownership.clientId })
    .from(ownership)
    .where(and(eq(ownership.patientId, patientId), ownsToday()))
  if ((current?.clientId ?? null) !== insteadOf) return 'other-owner'
  if (insteadOf === clientId) return 'same'
  if (current) await db.update(ownership).set({ validTo: practiceToday() }).where(eq(ownership.id, current.id))
  await db.insert(ownership).values({ id: ownershipId, patientId, clientId, role: 'owner', validFrom: practiceToday() })
  return 'changed'
}
