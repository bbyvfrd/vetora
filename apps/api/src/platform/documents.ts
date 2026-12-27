import { DOCUMENT_TEMPLATE_VERSION, type DocumentContents } from '@vetora/contracts'
import { desc, eq } from 'drizzle-orm'
import type { LangCode } from './db/domains.js'
import { issuedDocument, location, practiceSettings, staffMember } from './db/platform-tables.js'
import { uuidv7 } from './ids.js'
import { readLogo } from './logo.js'
import { printDocument } from './renderer.js'
import { practiceContext } from './request-context.js'
import { linkToObject, sha256Of, storeObject } from './storage.js'

/**
 * The documents a practice issued (#96; spec #95, ADR 0018): printed by the renderer, their bytes in the object storage
 * and a row that never changes. Every function runs in the request's transaction.
 */

/** What a document is of: the rows its own names. */
export type DocumentOf = {
  patientId: string | null
  clientId: string | null
  encounterId: string | null
  prescriptionId: string | null
  invoiceId: string | null
}

/**
 * The practice as a letterhead has it, with the address and phone of a branch, and who prints. What was written at a
 * branch prints as that one's, wherever it is printed.
 */
export async function letterhead(locationId: string) {
  const { db, actor } = practiceContext()
  const [settings] = await db.select().from(practiceSettings)
  const [branch] = await db
    .select({ address: location.address, phone: location.phone })
    .from(location)
    .where(eq(location.id, locationId))
  const [printedBy] = await db
    .select({ name: staffMember.displayName })
    .from(staffMember)
    .where(eq(staffMember.id, actor.id))
  if (!settings) throw new Error('the practice has no settings row to print its name from')
  return {
    clinic: {
      name: settings.displayName,
      address: branch?.address ?? settings.address,
      phone: branch?.phone ?? settings.phone,
      taxId: settings.taxId,
      logoHash: settings.logoHash,
    },
    timeZone: settings.timeZone,
    language: settings.defaultLanguage,
    printedBy: printedBy?.name ?? null,
  }
}

const columns = {
  id: issuedDocument.id,
  kind: issuedDocument.kind,
  language: issuedDocument.language,
  issuedAt: issuedDocument.issuedAt,
  issuedBy: { id: staffMember.id, displayName: staffMember.displayName },
  visitId: issuedDocument.encounterId,
  invoiceId: issuedDocument.invoiceId,
}

const read = () => {
  const { db } = practiceContext()
  return db.select(columns).from(issuedDocument).innerJoin(staffMember, eq(staffMember.id, issuedDocument.issuedBy))
}

/**
 * Issue a document as the actor (IN-1): printed, stored and written down. The same contents of the same thing, in the
 * same language and from the same template, are the document already there.
 */
export async function issueDocument(of: DocumentOf, contents: DocumentContents, language: LangCode) {
  const { db, actor, practice } = practiceContext()
  const templateVersion = DOCUMENT_TEMPLATE_VERSION
  const identity = JSON.stringify([of, language, templateVersion, contents])
  const contentsHash = await sha256Of(new TextEncoder().encode(identity))
  const standing = async () => (await read().where(eq(issuedDocument.contentsHash, contentsHash)))[0]
  const before = await standing()
  if (before) return before

  const bytes = await printDocument(contents, language, await readLogo(contents.clinic.logoHash))
  const id = uuidv7()
  const stored = { key: `${practice.id}/${id}`, bytes, sha256: await sha256Of(bytes) }
  const added = await db
    .insert(issuedDocument)
    .values({
      id,
      ...of,
      kind: contents.kind,
      language,
      templateVersion,
      contentsHash,
      storageKey: stored.key,
      sizeBytes: bytes.byteLength,
      sha256: stored.sha256,
      issuedBy: actor.id,
    })
    .onConflictDoNothing({ target: issuedDocument.contentsHash })
    .returning({ id: issuedDocument.id })
  // The bytes after the row, so a storage that fails takes it back; another request may have issued the same meanwhile.
  if (added.length > 0) await storeObject({ ...stored, contentType: 'application/pdf' })
  const issued = await standing()
  if (!issued) throw new Error('an issued document is not there')
  return issued
}

/** What was issued of an animal, a visit or an invoice, the newest first. */
export async function documentsOf(whose: { patientId?: string; visitId?: string; invoiceId?: string }) {
  const [column, id] = whose.patientId
    ? ([issuedDocument.patientId, whose.patientId] as const)
    : whose.visitId
      ? ([issuedDocument.encounterId, whose.visitId] as const)
      : ([issuedDocument.invoiceId, whose.invoiceId ?? ''] as const)
  return read().where(eq(column, id)).orderBy(desc(issuedDocument.issuedAt), desc(issuedDocument.id))
}

/** A link to a document's PDF; undefined when there is none. */
export async function linkToDocument(id: string) {
  const { db } = practiceContext()
  const [found] = await db
    .select({ key: issuedDocument.storageKey })
    .from(issuedDocument)
    .where(eq(issuedDocument.id, id))
  return found && linkToObject(found.key)
}
