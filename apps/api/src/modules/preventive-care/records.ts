import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { staffMember } from '../../platform/db/platform-tables.js'
import { readPracticeToday } from '../../platform/practice-day.js'
import { practiceContext } from '../../platform/request-context.js'
import { holds } from '../../platform/rows.js'
import { followLatest, latestFirst, latestRecord } from './due.js'
import { isOffered, protocolName } from './protocols.js'
import { preventiveProtocol, preventiveRecord } from './schema.js'

/**
 * What an animal was given under a protocol (spec #90; ADR 0017). The caller holds the animal, so two records at once
 * leave it one open due item, and the dose, its stock, its charge, the record and what is due are one transaction.
 */

/** A patient the caller holds. */
type Held = { id: string; speciesId: string }

/** What was given at a visit, when, and to whom. */
export type Giving = {
  administrationId: string
  /** The practice's day. */
  givenOn: string
  encounterId: string
  productId: string
  patient: Held
}
export type Scheduled = { protocolId: string; nextDueOn: string | null }

export type RecordRefusal =
  /** The protocol is of another species, or no longer used, or not there. */
  | 'no-protocol'
  /** The next one is due on the day this one was given, or before. */
  | 'next-too-soon'

/** Record what was given at a visit; why not, when it cannot be. */
export async function recordGiving(giving: Giving, scheduled: Scheduled): Promise<RecordRefusal | undefined> {
  const { db, actor } = practiceContext()
  const { patient, ...given } = giving
  const { protocolId, nextDueOn } = scheduled
  if (!(await isOffered(protocolId, patient.speciesId))) return 'no-protocol'
  if (nextDueOn && nextDueOn <= given.givenOn) return 'next-too-soon'
  await db
    .insert(preventiveRecord)
    .values({ patientId: patient.id, protocolId, ...given, nextDueOn, recordedBy: actor.id })
  await followLatest(patient.id, protocolId)
  return undefined
}

/** Something given elsewhere, as the passport has it. */
export type GivenElsewhere = Scheduled & { id: string; givenOn: string; product: string; batchNumber: string }

/**
 * Record something given elsewhere to a patient the caller holds. The same again changes nothing; its id for anything
 * else, or for a record taken off since, is `taken`.
 */
export async function recordElsewhere(
  patient: Held & { birthDate: string | null },
  input: GivenElsewhere,
): Promise<'recorded' | 'existing' | 'taken' | 'no-protocol' | 'in-future' | 'before-birth'> {
  const { db, actor } = practiceContext()
  const { id, protocolId, givenOn, nextDueOn } = input
  const [stored] = await db.select().from(preventiveRecord).where(eq(preventiveRecord.id, id))
  const row = {
    patientId: patient.id,
    protocolId,
    givenOn,
    nextDueOn,
    productName: input.product || null,
    batchNumber: input.batchNumber || null,
  }
  if (stored) {
    return holds(stored, row) && !stored.removedAt && !stored.administrationId ? 'existing' : 'taken'
  }
  if (!(await isOffered(protocolId, patient.speciesId))) return 'no-protocol'
  if (givenOn > (await readPracticeToday())) return 'in-future'
  if (patient.birthDate && givenOn < patient.birthDate) return 'before-birth'
  const written = await db
    .insert(preventiveRecord)
    .values({ id, ...row, recordedBy: actor.id })
    .onConflictDoNothing({ target: preventiveRecord.id })
    .returning({ id: preventiveRecord.id })
  if (written.length === 0) return 'taken'
  await followLatest(patient.id, protocolId)
  return 'recorded'
}

/**
 * Take off a record of a patient the caller holds, written by mistake: what it had made due is cancelled and the one
 * before it counts again. What was given at a visit stays given and charged, so only whoever gives may take it off.
 */
export async function takeOff(
  patientId: string,
  id: string,
  { mayTakeOffGiven }: { mayTakeOffGiven: boolean },
): Promise<'removed' | 'missing' | 'not-permitted'> {
  const { db, actor } = practiceContext()
  const [stored] = await db
    .select()
    .from(preventiveRecord)
    .where(and(eq(preventiveRecord.id, id), eq(preventiveRecord.patientId, patientId)))
  if (!stored) return 'missing'
  if (stored.administrationId && !mayTakeOffGiven) return 'not-permitted'
  if (stored.removedAt) return 'removed'
  const wasLatest = (await latestRecord(patientId, stored.protocolId))?.id === id
  await db
    .update(preventiveRecord)
    .set({ removedAt: sql`now()`, removedBy: actor.id })
    .where(eq(preventiveRecord.id, id))
  await followLatest(patientId, stored.protocolId, { reopen: wasLatest })
  return 'removed'
}

/** What each thing given was recorded under, and when the next one is due, by its id. */
export async function schedulesOf(administrationIds: readonly string[]) {
  if (administrationIds.length === 0) return new Map<string, never>()
  const { db } = practiceContext()
  const rows = await db
    .select({
      id: preventiveRecord.administrationId,
      protocol: preventiveProtocol,
      nextDueOn: preventiveRecord.nextDueOn,
    })
    .from(preventiveRecord)
    .innerJoin(preventiveProtocol, eq(preventiveProtocol.id, preventiveRecord.protocolId))
    .where(and(inArray(preventiveRecord.administrationId, [...administrationIds]), isNull(preventiveRecord.removedAt)))
  return new Map(
    rows.flatMap(({ id, protocol, nextDueOn }) =>
      id ? [[id, { protocol: protocolName(protocol), nextDueOn }] as const] : [],
    ),
  )
}

/** Everything an animal was given on a schedule and was not taken off, the last given first. */
export async function recordsOf(patientId: string) {
  const { db } = practiceContext()
  const rows = await db
    .select({
      row: preventiveRecord,
      protocol: preventiveProtocol,
      recordedBy: { id: staffMember.id, displayName: staffMember.displayName },
    })
    .from(preventiveRecord)
    .innerJoin(preventiveProtocol, eq(preventiveProtocol.id, preventiveRecord.protocolId))
    .innerJoin(staffMember, eq(staffMember.id, preventiveRecord.recordedBy))
    .where(and(eq(preventiveRecord.patientId, patientId), isNull(preventiveRecord.removedAt)))
    .orderBy(...latestFirst)
  return rows.map(({ row, protocol, recordedBy }) => ({
    id: row.id,
    protocol: protocolName(protocol),
    givenOn: row.givenOn,
    nextDueOn: row.nextDueOn,
    /** What was given at a visit; null for something given elsewhere, which its product and batch say. */
    given:
      row.encounterId && row.administrationId
        ? { visitId: row.encounterId, administrationId: row.administrationId }
        : null,
    elsewhere: { product: row.productName, batchNumber: row.batchNumber },
    recordedBy,
  }))
}
