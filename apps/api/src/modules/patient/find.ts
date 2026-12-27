import { and, asc, eq, inArray, or, type SQL, sql } from 'drizzle-orm'
import { holdsWord, wordsOf } from '../../platform/db/text.js'
import { practiceContext } from '../../platform/request-context.js'
import { breedNamesOf, ownsToday, speciesNamesOf } from './patients.js'
import { breed, ownership, patient, species } from './schema.js'

/**
 * Finding an animal (spec #83, story 1; #84), dead or alive (PT-4), by its own name or microchip or by whoever owns it
 * today. Who the clients are is the Client module's to say: their ids are passed in.
 */

/** A patient as a list names them, with the client who owns them today. */
async function found(where: SQL | undefined, limit: number) {
  const { db } = practiceContext()
  const rows = await db
    .select({ patient, species, breed, ownerId: ownership.clientId })
    .from(patient)
    .innerJoin(species, eq(species.id, patient.speciesId))
    .leftJoin(breed, eq(breed.id, patient.breedId))
    .leftJoin(ownership, and(eq(ownership.patientId, patient.id), ownsToday()))
    .where(where)
    .orderBy(asc(patient.name), asc(patient.id))
    .limit(limit)
  return rows.map((row) => ({
    id: row.patient.id,
    name: row.patient.name,
    species: speciesNamesOf(row.species),
    breed: row.breed ? breedNamesOf(row.breed) : null,
    sex: row.patient.sex,
    lifeStatus: row.patient.lifeStatus,
    ownerId: row.ownerId,
  }))
}

/** Patients by id (#84: the ones seen last). */
export const patientsById = (ids: readonly string[]) =>
  ids.length === 0 ? Promise.resolve([]) : found(inArray(patient.id, [...ids]), ids.length)

/** Each word is a search of its own; more of them than any name has narrow nothing further. */
const WORDS_LOOKED_FOR = 8

/** One array and not a parameter for each: a letter can be in the name of every client. */
const ownedBy = (clientIds: readonly string[]) =>
  clientIds.length === 0
    ? undefined
    : sql`exists (select 1 from ${ownership} where ${and(eq(ownership.patientId, patient.id), ownsToday())} and ${ownership.clientId} = any(${sql.param(clientIds)}::uuid[]))`

/**
 * The patients a typed text finds: each of its words is in the animal's name or its owner's, so "reks məmmədov" finds
 * one of many; a number is part of a microchip or of the owner's phone.
 */
export async function findPatients(
  text: string,
  limit: number,
  clients: { named: (word: string) => Promise<string[]>; reachedAt: (phone: string) => Promise<string[]> },
) {
  const words = wordsOf(text)
  if (words) {
    const holds: SQL[] = []
    for (const word of words.slice(0, WORDS_LOOKED_FOR)) {
      holds.push(or(holdsWord(sql`${patient.name}`, word), ownedBy(await clients.named(word))) as SQL)
    }
    return found(and(...holds), limit)
  }
  const digits = text.replaceAll(/\D/g, '')
  if (digits === '') return []
  const chip = sql`position(${digits} in ${patient.microchipNumber}) > 0`
  return found(or(chip, ownedBy(await clients.reachedAt(text))), limit)
}
