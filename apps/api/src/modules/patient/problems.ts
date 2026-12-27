import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { practiceContext } from '../../platform/request-context.js'
import { patientProblem } from './schema.js'

/**
 * A patient's problem list (CR-6; spec #83; #84): it belongs to the patient, and a visit only says where a problem was
 * opened or resolved. The database holds that visit to be the patient's own.
 */

/** Blank text is no text. */
const textOrNull = (value: string) => (value === '' ? null : value)

/** The active problems first, then the resolved ones, each the newest first. */
export async function problemsOf(patientId: string) {
  const { db } = practiceContext()
  const rows = await db
    .select()
    .from(patientProblem)
    .where(eq(patientProblem.patientId, patientId))
    .orderBy(asc(patientProblem.status), desc(patientProblem.openedAt), desc(patientProblem.id))
  return rows.map((row) => ({
    id: row.id,
    version: row.version,
    title: row.title,
    note: row.note ?? '',
    status: row.status,
    openedAt: row.openedAt,
    resolvedAt: row.resolvedAt,
    openedAtVisitId: row.openedInEncounterId,
    resolvedAtVisitId: row.resolvedInEncounterId,
  }))
}

type NewProblem = { id: string; patientId: string; title: string; note: string; visitId: string | null }

/** Add a problem; the same one again changes nothing, and another under its id is `taken`. */
export async function addProblem(input: NewProblem): Promise<'added' | 'taken'> {
  const { db } = practiceContext()
  const row = {
    patientId: input.patientId,
    title: input.title,
    note: textOrNull(input.note),
    openedInEncounterId: input.visitId,
  }
  const added = await db
    .insert(patientProblem)
    .values({ id: input.id, ...row })
    .onConflictDoNothing({ target: patientProblem.id })
    .returning({ id: patientProblem.id })
  if (added.length > 0) return 'added'
  const [stored] = await db.select().from(patientProblem).where(eq(patientProblem.id, input.id))
  const same =
    stored &&
    stored.patientId === row.patientId &&
    stored.title === row.title &&
    stored.note === row.note &&
    stored.openedInEncounterId === row.openedInEncounterId
  return same ? 'added' : 'taken'
}

type ProblemChange = NewProblem & { version: number; status: 'active' | 'resolved' }

/**
 * Change a problem against the version the person read: resolved now, at the visit if there is one; or active again,
 * which forgets when it was resolved, the audit keeping it.
 */
export async function changeProblem(input: ProblemChange): Promise<'changed' | 'stale' | 'missing'> {
  const { db } = practiceContext()
  const ofPatient = and(eq(patientProblem.id, input.id), eq(patientProblem.patientId, input.patientId))
  const [stored] = await db.select().from(patientProblem).where(ofPatient).for('update')
  if (!stored) return 'missing'
  if (stored.version !== input.version) return 'stale'
  const moved = stored.status !== input.status
  const resolution =
    input.status === 'resolved'
      ? { resolvedAt: sql`now()`, resolvedInEncounterId: input.visitId }
      : { resolvedAt: null, resolvedInEncounterId: null }
  await db
    .update(patientProblem)
    .set({ title: input.title, note: textOrNull(input.note), status: input.status, ...(moved ? resolution : {}) })
    .where(ofPatient)
  return 'changed'
}
