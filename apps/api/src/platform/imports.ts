import { desc, eq, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { importBatch, practiceSettings, staffMember } from './db/platform-tables.js'
import { practiceContext } from './request-context.js'

/**
 * The clinic's own lists as they were brought in (spec #108, ADR 0021): one row for each, naming what it added; taking
 * one back, which the database does; and closing the import, which is the clinic's go live.
 */

export type ImportBatch = Pick<
  typeof importBatch.$inferInsert,
  'id' | 'kind' | 'fileName' | 'clients' | 'patients' | 'breeds' | 'debtMinor' | 'previewKey'
>

/** One import after the other: whoever brings in a list waits here, and finds what the one before wrote. */
export async function holdImports(): Promise<void> {
  await practiceContext().db.select({ id: practiceSettings.id }).from(practiceSettings).for('update')
}

/** The preview an import was made by; undefined when there is none under this id. */
export async function importedUnder(id: string): Promise<{ previewKey: string } | undefined> {
  const { db } = practiceContext()
  const [row] = await db.select({ previewKey: importBatch.previewKey }).from(importBatch).where(eq(importBatch.id, id))
  return row
}

/** Write what is brought in; its rows follow in the same transaction. The database refuses it once the import is closed. */
export async function recordImport(batch: ImportBatch): Promise<void> {
  const { db, actor } = practiceContext()
  await db.insert(importBatch).values({ ...batch, appliedBy: actor.id })
}

/** Take an import back whole; false when there is none under this id. One taken back before stays as it is. */
export async function revertImport(id: string): Promise<boolean> {
  if (!(await importedUnder(id))) return false
  await practiceContext().db.execute(sql`select revert_import(${id}::uuid)`)
  return true
}

/** From now on nothing is brought in or taken back. Once: a second time changes nothing. */
export async function closeImports(): Promise<void> {
  const { db } = practiceContext()
  await db.update(practiceSettings).set({ goLiveAt: sql`now()` }).where(sql`${practiceSettings.goLiveAt} is null`)
}

/** When the import was closed, and every import, the latest first. */
export async function importsMade() {
  const { db } = practiceContext()
  const reverter = alias(staffMember, 'reverter')
  const [settings] = await db.select({ closedAt: practiceSettings.goLiveAt }).from(practiceSettings)
  const imports = await db
    .select({
      id: importBatch.id,
      kind: importBatch.kind,
      fileName: importBatch.fileName,
      clients: importBatch.clients,
      patients: importBatch.patients,
      breeds: importBatch.breeds,
      debtMinor: importBatch.debtMinor,
      importedAt: importBatch.appliedAt,
      importedBy: { id: staffMember.id, displayName: staffMember.displayName },
      revertedAt: importBatch.revertedAt,
      revertedBy: { id: reverter.id, displayName: reverter.displayName },
    })
    .from(importBatch)
    .innerJoin(staffMember, eq(staffMember.id, importBatch.appliedBy))
    .leftJoin(reverter, eq(reverter.id, importBatch.revertedBy))
    .orderBy(desc(importBatch.appliedAt), desc(importBatch.id))
  return { closedAt: settings?.closedAt ?? null, imports }
}
