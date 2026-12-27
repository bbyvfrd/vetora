import { eq, isNotNull } from 'drizzle-orm'
import type { LangCode } from '../../platform/db/domains.js'
import { inParts } from '../../platform/db/parts.js'
import { practiceToday } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { ownsToday } from './patients.js'
import { breed, ownership, patient, type SEXES } from './schema.js'

/** The animals of a clinic's own list (spec #108, ADR 0021): those it may name already, and those it brings in. */

/** The animals each client owns today, by name and species, and every microchip on record. */
export async function patientsToMatch(): Promise<{
  owned: { clientId: string; name: string; speciesId: string }[]
  microchips: string[]
}> {
  const { db } = practiceContext()
  const owned = await db
    .select({ clientId: ownership.clientId, name: patient.name, speciesId: patient.speciesId })
    .from(ownership)
    .innerJoin(patient, eq(patient.id, ownership.patientId))
    .where(ownsToday())
  const chipped = await db
    .select({ number: patient.microchipNumber })
    .from(patient)
    .where(isNotNull(patient.microchipNumber))
  return { owned, microchips: chipped.flatMap(({ number }) => number ?? []) }
}

/** A breed the clinic did not have, in the language of the list. */
export type BroughtBreed = { id: string; speciesId: string; language: LangCode; name: string }

/** An animal a list names, with the client who owns it. */
export type BroughtPatient = {
  id: string
  clientId: string
  name: string
  speciesId: string
  breedId: string | null
  sex: (typeof SEXES)[number]
  isNeutered: boolean
  birthDate: string | null
  birthDateIsEstimate: boolean
  colour: string | null
  microchipNumber: string | null
}

/** Write the breeds and the animals an import brings in, each owned by its client from the practice's today (PT-1). */
export async function bringPatients(
  importBatchId: string,
  { breeds, patients }: { breeds: readonly BroughtBreed[]; patients: readonly BroughtPatient[] },
): Promise<void> {
  const { db } = practiceContext()
  for (const part of inParts(breeds)) {
    await db.insert(breed).values(
      part.map(({ id, speciesId, language, name }) => ({
        id,
        speciesId,
        nameAz: language === 'az' ? name : null,
        nameRu: language === 'ru' ? name : null,
        nameEn: language === 'en' ? name : null,
        importBatchId,
      })),
    )
  }
  for (const part of inParts(patients)) {
    await db.insert(patient).values(part.map(({ clientId: _, ...animal }) => ({ ...animal, importBatchId })))
    await db.insert(ownership).values(
      part.map(({ id, clientId }) => ({
        patientId: id,
        clientId,
        role: 'owner' as const,
        validFrom: practiceToday(),
        importBatchId,
      })),
    )
  }
}
