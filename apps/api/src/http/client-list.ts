import {
  type ClientList,
  type ClientListPreview,
  type ClientListRow,
  folded,
  NAME_MAX,
  type RowFate,
} from '@vetora/contracts'
import type { BroughtClient } from '../modules/client/index.js'
import { type BroughtBreed, type BroughtPatient, listSpecies, patientsToMatch } from '../modules/patient/index.js'
import { uuidv7 } from '../platform/ids.js'
import { readPracticeToday } from '../platform/practice-day.js'
import { birthDateOf, isTooLong, microchipOf, sexOf, speciesCodeOf, yesOf } from './import-cells.js'
import { clinicPeople, type ListOwner, ownerKeys, ownerOf, People } from './list-owners.js'
import { previewKey } from './preview-key.js'

/**
 * What a clinic's own list of clients and their animals would do (spec #108, stories 1 to 4; #109): each row read and
 * told apart from what the clinic has and from what the list said before, and nothing written. The import works it out
 * again and writes what comes out, so what was previewed is what is brought in.
 */

type RowPlan = ClientListPreview['rows'][number]
type Problems = RowPlan['problems']

type ListAnimal = Omit<BroughtPatient, 'id' | 'clientId' | 'breedId'> & { breed: string | null }

/** What the import would write. */
export type ClientListPlan = {
  preview: ClientListPreview
  clients: BroughtClient[]
  breeds: BroughtBreed[]
  patients: BroughtPatient[]
}

/** The cells that say something of an animal: a row with none of them has an owner alone. */
const ANIMAL_CELLS = ['petName', 'species', 'breed', 'sex', 'neutered', 'birthDate', 'colour', 'microchip'] as const

type Catalog = { today: string; speciesIds: Map<string, string> }

/** The animal a row names, or what is wrong with it; undefined for an owner alone. */
function animalOf(row: ClientListRow, { today, speciesIds }: Catalog): { animal: ListAnimal } | Problems | undefined {
  if (!ANIMAL_CELLS.some((field) => row[field])) return undefined
  const problems: Problems = []
  const read = <Value>(field: (typeof ANIMAL_CELLS)[number], how: (text: string) => Value | undefined) => {
    const text = row[field]
    if (!text) return undefined
    const value = how(text)
    if (value === undefined) problems.push({ field, code: 'unreadable' })
    return value
  }
  if (!row.petName) problems.push({ field: 'petName', code: 'missing' })
  if (!row.species) problems.push({ field: 'species', code: 'missing' })
  for (const field of ['petName', 'breed', 'colour'] as const) {
    if (isTooLong(row[field], NAME_MAX)) problems.push({ field, code: 'too_long' })
  }
  const speciesId = read('species', (text) => speciesIds.get(folded(text)) ?? speciesIds.get(speciesCodeOf(text) ?? ''))
  const sex = read('sex', sexOf)
  const neutered = read('neutered', yesOf)
  const born = read('birthDate', (text) => birthDateOf(text, today))
  const microchipNumber = read('microchip', microchipOf)
  if (born && born.day > today) problems.push({ field: 'birthDate', code: 'in_future' })
  if (problems.length > 0 || !row.petName || !speciesId) return problems
  return {
    animal: {
      name: row.petName,
      speciesId,
      breed: row.breed || null,
      sex: sex?.sex ?? 'unknown',
      isNeutered: neutered ?? sex?.neutered ?? false,
      birthDate: born?.day ?? null,
      birthDateIsEstimate: born?.estimate ?? false,
      colour: row.colour || null,
      microchipNumber: microchipNumber ?? null,
    },
  }
}

export async function planClientList({ language, rows }: ClientList): Promise<ClientListPlan> {
  const catalog = await listSpecies()
  const speciesIds = new Map(
    catalog.flatMap(({ id, code, name }) => [code, name.az, name.ru, name.en].map((text) => [folded(text), id])),
  )
  const breedKey = (speciesId: string, name: string) => `${speciesId} ${folded(name)}`
  const breedIds = new Map(
    catalog.flatMap(({ id, breeds }) =>
      breeds.flatMap((breed) =>
        [breed.name.az, breed.name.ru, breed.name.en].flatMap((name) =>
          name ? [[breedKey(id, name), breed.id] as const] : [],
        ),
      ),
    ),
  )
  const today = await readPracticeToday()
  const { people: clinic } = await clinicPeople()
  const { owned, microchips } = await patientsToMatch()
  const animalKey = (ownerId: string, animal: { name: string; speciesId: string }) =>
    `${ownerId} ${animal.speciesId} ${folded(animal.name)}`
  const known = new Set(owned.map(({ clientId, ...animal }) => animalKey(clientId, animal)))
  const recorded = new Set(microchips)
  const taken = new Set(recorded)

  const listed = new People<string>()
  const plan: Omit<ClientListPlan, 'preview'> = { clients: [], breeds: [], patients: [] }
  const animals = new Set<string>()

  /** Whose row it is: the clinic's client, somebody the list named before, or a new one, with whoever is close to them. */
  const ownerFor = (owner: ListOwner): { id: string; fate: RowFate; problems: Problems } => {
    const keys = ownerKeys(owner)
    const [there] = clinic.same(keys)
    if (there) return { id: there, fate: 'known', problems: [] }
    const [before] = listed.same(keys)
    if (before) return { id: before, fate: 'repeated', problems: [] }
    const problems: Problems = []
    if (!owner.phone) problems.push({ field: 'phone', code: 'no_phone' })
    if ([...clinic.atPhone(keys.phone), ...listed.atPhone(keys.phone)].length > 0) {
      problems.push({ field: 'phone', code: 'phone_shared' })
    }
    if ([...clinic.named(keys.name), ...listed.named(keys.name)].length > 0) {
      problems.push({ field: 'ownerName', code: 'name_shared' })
    }
    const id = uuidv7()
    listed.add(id, { name: keys.name, phones: keys.phone ? [keys.phone] : [] })
    plan.clients.push({ id, preferredLanguage: language, ...owner })
    return { id, fate: 'new', problems }
  }

  const planned = rows.map((row): RowPlan => {
    const named = ownerOf(row)
    const described = animalOf(row, { today, speciesIds })
    const wrong = [...('problems' in named ? named.problems : []), ...(Array.isArray(described) ? described : [])]
    if ('problems' in named || Array.isArray(described)) return { owner: null, patient: null, problems: wrong }
    if (!described) {
      const owner = ownerFor(named.owner)
      return { owner: owner.fate, patient: null, problems: owner.problems }
    }
    const { breed, ...animal } = described.animal
    const keys = ownerKeys(named.owner)
    const theirs = clinic.same(keys)[0] ?? listed.same(keys)[0]
    const isKnown = theirs !== undefined && known.has(animalKey(theirs, animal))
    const isRepeated = theirs !== undefined && animals.has(animalKey(theirs, animal))
    const chip = animal.microchipNumber
    if (chip && !isKnown && !isRepeated && taken.has(chip)) {
      const code = recorded.has(chip) ? 'taken' : 'repeated'
      return { owner: null, patient: null, problems: [{ field: 'microchip', code }] }
    }

    const owner = ownerFor(named.owner)
    if (isKnown || isRepeated) {
      return { owner: owner.fate, patient: isKnown ? 'known' : 'repeated', problems: owner.problems }
    }
    const problems = owner.problems
    let breedId = breed ? breedIds.get(breedKey(animal.speciesId, breed)) : undefined
    if (breed && !breedId) {
      breedId = uuidv7()
      breedIds.set(breedKey(animal.speciesId, breed), breedId)
      plan.breeds.push({ id: breedId, speciesId: animal.speciesId, language, name: breed })
      problems.push({ field: 'breed', code: 'new_breed' })
    }
    if (chip) taken.add(chip)
    animals.add(animalKey(owner.id, animal))
    plan.patients.push({ ...animal, id: uuidv7(), clientId: owner.id, breedId: breedId ?? null })
    return { owner: owner.fate, patient: 'new', problems }
  })

  const counts = { clients: plan.clients.length, patients: plan.patients.length, breeds: plan.breeds.length }
  return { ...plan, preview: { key: await previewKey({ language, rows, planned }), rows: planned, ...counts } }
}
