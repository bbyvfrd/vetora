import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { ALERT_KINDS } from '../../platform/db/domains.js'
import { practiceContext } from '../../platform/request-context.js'
import { patientAlert } from './schema.js'

/** The handling warnings of patients (docs/domain.md §7.3, Alert; spec #83, story 4; #84): set, and cleared once. */

export type Alert = { id: string; kind: (typeof ALERT_KINDS)[number]; text: string }

/** The alerts that stand of each patient, by its id, in the order they were set. */
export async function alertsOf(patientIds: readonly string[]): Promise<Map<string, Alert[]>> {
  if (patientIds.length === 0) return new Map()
  const { db } = practiceContext()
  const rows = await db
    .select({
      patientId: patientAlert.patientId,
      id: patientAlert.id,
      kind: patientAlert.kind,
      text: patientAlert.text,
    })
    .from(patientAlert)
    .where(and(inArray(patientAlert.patientId, [...patientIds]), isNull(patientAlert.clearedAt)))
    .orderBy(asc(patientAlert.createdAt), asc(patientAlert.id))
  const byPatient = new Map<string, Alert[]>()
  for (const { patientId, ...alert } of rows) byPatient.set(patientId, [...(byPatient.get(patientId) ?? []), alert])
  return byPatient
}

/** Set an alert; the same one again changes nothing, and another under its id is `taken`. */
export async function setAlert(input: Alert & { patientId: string }): Promise<'set' | 'taken'> {
  const { db } = practiceContext()
  const set = await db
    .insert(patientAlert)
    .values(input)
    .onConflictDoNothing({ target: patientAlert.id })
    .returning({ id: patientAlert.id })
  if (set.length > 0) return 'set'
  const [stored] = await db.select().from(patientAlert).where(eq(patientAlert.id, input.id))
  const same = stored?.patientId === input.patientId && stored.kind === input.kind && stored.text === input.text
  return same ? 'set' : 'taken'
}

/** Clear an alert as the actor (IN-1); clearing it twice changes nothing. */
export async function clearAlert(patientId: string, id: string): Promise<'cleared' | 'missing'> {
  const { db, actor } = practiceContext()
  const ofPatient = and(eq(patientAlert.id, id), eq(patientAlert.patientId, patientId))
  const cleared = await db
    .update(patientAlert)
    .set({ clearedAt: sql`now()`, clearedBy: actor.id })
    .where(and(ofPatient, isNull(patientAlert.clearedAt)))
    .returning({ id: patientAlert.id })
  if (cleared.length > 0) return 'cleared'
  const [stored] = await db.select({ id: patientAlert.id }).from(patientAlert).where(ofPatient)
  return stored ? 'cleared' : 'missing'
}
