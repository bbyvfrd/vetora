import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { practiceContext } from '../../platform/request-context.js'
import { encounterDiagnosis } from './schema.js'

/**
 * A visit's diagnoses as a list beside the note (#86; spec #83, story 10), made and taken off while it is a draft: the
 * database freezes them with the visit (CR-1). Every function runs in the request's transaction.
 */

/** The diagnoses of each visit, in the order they were made, by the visit's id; none for a visit without. */
export async function diagnosesOf(visitIds: readonly string[]) {
  const { db } = practiceContext()
  const rows = await db
    .select()
    .from(encounterDiagnosis)
    .where(and(inArray(encounterDiagnosis.encounterId, [...visitIds]), isNull(encounterDiagnosis.removedAt)))
    .orderBy(asc(encounterDiagnosis.createdAt), asc(encounterDiagnosis.id))
  return Map.groupBy(
    rows.map(({ id, encounterId, text, kind, patientProblemId }) => ({
      id,
      visitId: encounterId,
      text,
      kind,
      problemId: patientProblemId,
    })),
    ({ visitId }) => visitId,
  )
}

type NewDiagnosis = Pick<typeof encounterDiagnosis.$inferSelect, 'id' | 'text' | 'kind'> & {
  visit: { id: string; patientId: string }
  /** The problem it opened, on the patient's list already. */
  problemId: string | null
}

/**
 * What is stored under a new diagnosis's id: the `same` one, so there is nothing to do even once the visit is completed;
 * another, or one taken off since, which is `taken`; or nothing.
 */
export async function storedDiagnosis({ id, visit, text, kind, problemId }: NewDiagnosis) {
  const { db } = practiceContext()
  const [stored] = await db.select().from(encounterDiagnosis).where(eq(encounterDiagnosis.id, id))
  if (!stored) return undefined
  const same =
    !stored.removedAt &&
    stored.encounterId === visit.id &&
    stored.text === text &&
    stored.kind === kind &&
    stored.patientProblemId === problemId
  return same ? 'same' : 'taken'
}

/** Add a diagnosis whose id `storedDiagnosis` found free; `taken` when another visit's took it meanwhile. */
export async function addDiagnosis({ id, visit, text, kind, problemId }: NewDiagnosis): Promise<'added' | 'taken'> {
  const { db } = practiceContext()
  const added = await db
    .insert(encounterDiagnosis)
    .values({ id, encounterId: visit.id, patientId: visit.patientId, text, kind, patientProblemId: problemId })
    .onConflictDoNothing({ target: encounterDiagnosis.id })
    .returning({ id: encounterDiagnosis.id })
  return added.length > 0 ? 'added' : 'taken'
}

/** Take a diagnosis off a draft visit; one taken off already stays off. The problem it opened stays on the list. */
export async function removeDiagnosis(visitId: string, id: string): Promise<'removed' | 'missing'> {
  const { db } = practiceContext()
  const ofVisit = and(eq(encounterDiagnosis.id, id), eq(encounterDiagnosis.encounterId, visitId))
  const removed = await db
    .update(encounterDiagnosis)
    .set({ removedAt: sql`now()` })
    .where(and(ofVisit, isNull(encounterDiagnosis.removedAt)))
    .returning({ id: encounterDiagnosis.id })
  if (removed.length > 0) return 'removed'
  const [stored] = await db.select({ id: encounterDiagnosis.id }).from(encounterDiagnosis).where(ofVisit)
  return stored ? 'removed' : 'missing'
}
