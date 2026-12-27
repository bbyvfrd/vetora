import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm'
import { OPEN_DUE_STATUSES } from '../../platform/db/domains.js'
import { practiceContext } from '../../platform/request-context.js'
import { protocolName } from './protocols.js'
import { dueItem, preventiveProtocol, preventiveRecord } from './schema.js'

/** What an animal is due for (ADR 0017): at most one open item for a protocol, which follows the latest record. */

/** An item nobody has finished yet. */
const isOpen = () => inArray(dueItem.status, [...OPEN_DUE_STATUSES])

/** The last given first; of two given on one day, the last written down. */
export const latestFirst = [desc(preventiveRecord.givenOn), desc(preventiveRecord.createdAt), desc(preventiveRecord.id)]

/**
 * Bring what is due under a protocol in line with the records that stand, for an animal the caller holds: what an
 * earlier record had made due is done, what a record taken off had is cancelled, and the latest one's next date is
 * open. An item somebody finished by hand stays finished, unless a record taken off leaves its own the latest again
 * (`takenOff`).
 */
export async function followLatest(patientId: string, protocolId: string, { takenOff = false } = {}): Promise<void> {
  const { db } = practiceContext()
  const [latest] = await db
    .select({ id: preventiveRecord.id, nextDueOn: preventiveRecord.nextDueOn })
    .from(preventiveRecord)
    .where(
      and(
        eq(preventiveRecord.patientId, patientId),
        eq(preventiveRecord.protocolId, protocolId),
        isNull(preventiveRecord.removedAt),
      ),
    )
    .orderBy(...latestFirst)
    .limit(1)
  const items = await db
    .select({
      id: dueItem.id,
      recordId: dueItem.recordId,
      status: dueItem.status,
      removedAt: preventiveRecord.removedAt,
    })
    .from(dueItem)
    .innerJoin(preventiveRecord, eq(preventiveRecord.id, dueItem.recordId))
    .where(and(eq(dueItem.patientId, patientId), eq(dueItem.protocolId, protocolId)))
  const open = items.find(({ status }) => OPEN_DUE_STATUSES.some((one) => one === status))
  if (open && open.recordId !== latest?.id) {
    await db
      .update(dueItem)
      .set({ status: open.removedAt ? 'cancelled' : 'done' })
      .where(eq(dueItem.id, open.id))
  }
  if (!latest?.nextDueOn) return
  const own = items.find(({ recordId }) => recordId === latest.id)
  if (!own) {
    await db.insert(dueItem).values({ patientId, protocolId, recordId: latest.id, dueOn: latest.nextDueOn })
  } else if (takenOff && own.status === 'done') {
    await db.update(dueItem).set({ status: 'due' }).where(eq(dueItem.id, own.id))
  }
}

/** What an animal is due for under a protocol and nobody has finished, the first due first. */
export async function dueOf(patientId: string) {
  const { db } = practiceContext()
  const rows = await db
    .select({ id: dueItem.id, dueOn: dueItem.dueOn, protocol: preventiveProtocol })
    .from(dueItem)
    .innerJoin(preventiveProtocol, eq(preventiveProtocol.id, dueItem.protocolId))
    .where(and(eq(dueItem.patientId, patientId), isOpen()))
    .orderBy(asc(dueItem.dueOn), asc(dueItem.id))
  return rows.map(({ protocol, ...row }) => ({ ...row, protocol: protocolName(protocol) }))
}
