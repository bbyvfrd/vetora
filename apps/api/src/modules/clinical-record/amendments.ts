import { asc, eq, inArray } from 'drizzle-orm'
import type { AMENDMENT_SECTIONS } from '../../platform/db/domains.js'
import { staffMember } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { encounterAmendment } from './schema.js'

/**
 * What is said of a visit after it was completed (#86; spec #83, story 11; CR-1; ADR 0016): the visit never changes, and
 * the note reads as its sections were last amended. The database writes what each amendment followed. Every function runs
 * in the request's transaction.
 */

export type Section = (typeof AMENDMENT_SECTIONS)[number]

/** The amendments of each visit, the oldest first, by the visit's id; none for a visit without. */
export async function amendmentsOf(visitIds: readonly string[]) {
  const { db } = practiceContext()
  const rows = await db
    .select({ amendment: encounterAmendment, authorName: staffMember.displayName })
    .from(encounterAmendment)
    .innerJoin(staffMember, eq(staffMember.id, encounterAmendment.authorId))
    .where(inArray(encounterAmendment.encounterId, [...visitIds]))
    .orderBy(asc(encounterAmendment.amendedAt), asc(encounterAmendment.id))
  return Map.groupBy(
    rows.map(
      ({ amendment: { id, encounterId, section, priorText, newText, reason, authorId, amendedAt }, authorName }) => ({
        id,
        visitId: encounterId,
        section,
        priorText: priorText ?? '',
        newText,
        reason,
        author: { id: authorId, displayName: authorName },
        amendedAt,
      }),
    ),
    ({ visitId }) => visitId,
  )
}

type NewAmendment = {
  id: string
  visit: { id: string; clientId: string }
  section: Section
  /** What the person read the section to say. */
  priorText: string
  newText: string
  reason: string
}

/** Sections the client told (CR-5): the visit's client tells them still. */
const TOLD: readonly Section[] = ['reasonForVisit', 'anamnesis']

/**
 * Amend a completed visit as the actor, its author: `stale` when the section says something else by now than the person
 * read, for which the request rolls back. The same amendment again changes nothing, and another under its id is `taken`.
 */
export async function amendVisit(input: NewAmendment): Promise<'amended' | 'stale' | 'taken'> {
  const { id, visit, section, priorText, newText, reason } = input
  const { db, actor } = practiceContext()
  const [amended] = await db
    .insert(encounterAmendment)
    .values({
      id,
      encounterId: visit.id,
      section,
      newText,
      reason,
      reportedByClientId: TOLD.includes(section) ? visit.clientId : null,
      authorId: actor.id,
    })
    .onConflictDoNothing({ target: encounterAmendment.id })
    .returning({ priorText: encounterAmendment.priorText })
  if (amended) return (amended.priorText ?? '') === priorText ? 'amended' : 'stale'
  const [stored] = await db.select().from(encounterAmendment).where(eq(encounterAmendment.id, id))
  const same =
    stored?.encounterId === visit.id &&
    stored.section === section &&
    (stored.priorText ?? '') === priorText &&
    stored.newText === newText &&
    stored.reason === reason
  return same ? 'amended' : 'taken'
}
