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

/** Add a diagnosis; the same one again changes nothing, and another under its id is `taken`. */
export async function addDiagnosis({ id, visit, text, kind, problemId }: NewDiagnosis): Promise<'added' | 'taken'> {
  const { db } = practiceContext()
  const row = { encounterId: visit.id, patientId: visit.patientId, text, kind, patientProblemId: problemId }
  const added = await db
    .insert(encounterDiagnosis)
    .values({ id, ...row })
    .onConflictDoNothing({ target: encounterDiagnosis.id })
    .returning({ id: encounterDiagnosis.id })
  if (added.length > 0) return 'added'
  const [stored] = await db.select().from(encounterDiagnosis).where(eq(encounterDiagnosis.id, id))
  const same =
    stored?.encounterId === row.encounterId &&
    stored.text === text &&
    stored.kind === kind &&
    stored.patientProblemId === problemId
  return same ? 'added' : 'taken'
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
