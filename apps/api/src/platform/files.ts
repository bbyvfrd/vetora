import type { FileKind, FileType } from '@vetora/contracts'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { file, staffMember } from './db/platform-tables.js'
import { practiceContext } from './request-context.js'
import { linkToObject, storeObject } from './storage.js'

/**
 * The files of a patient (#87; spec #83, stories 12 and 13; ADR 0016): the row is the record, the bytes are in the
 * object storage under the practice's folder. A file is never changed; one attached by mistake is taken off, and the
 * row and the bytes stay. Every function but `typeOfFile` runs in the request's transaction.
 */

/** The first bytes of each type that may be attached: what a file is, whatever its name says. */
const SIGNATURES: [FileType, (bytes: Buffer) => boolean][] = [
  ['application/pdf', (bytes) => bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))],
  ['image/jpeg', (bytes) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))],
  ['image/png', (bytes) => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  [
    'image/webp',
    (bytes) => bytes.subarray(0, 4).equals(Buffer.from('RIFF')) && bytes.subarray(8, 12).equals(Buffer.from('WEBP')),
  ],
]

/** What the bytes are, or undefined for something that may not be attached. */
export async function typeOfFile(sent: Blob): Promise<FileType | undefined> {
  const bytes = Buffer.from(await sent.slice(0, 12).arrayBuffer())
  return SIGNATURES.find(([, matches]) => matches(bytes))?.[0]
}

const keyOf = (id: string) => `${practiceContext().practice.id}/${id}`

/** The patient's files, the newest first; those taken off are left out. */
export async function filesOf(patientId: string) {
  const { db } = practiceContext()
  return db
    .select({
      id: file.id,
      kind: file.kind,
      name: sql<string>`coalesce(${file.originalName}, '')`,
      contentType: file.contentType,
      sizeBytes: file.sizeBytes,
      visitId: file.encounterId,
      uploadedAt: file.uploadedAt,
      uploadedBy: { id: staffMember.id, displayName: staffMember.displayName },
    })
    .from(file)
    .innerJoin(staffMember, eq(staffMember.id, file.uploadedBy))
    .where(and(eq(file.patientId, patientId), isNull(file.removedAt)))
    .orderBy(desc(file.uploadedAt), desc(file.id))
}

/** The last 255 characters of a name, which keeps its ending; whole characters, as the column counts them. */
const endOf = (name: string) => [...name].slice(-255).join('')

type NewFile = {
  id: string
  patientId: string
  visitId: string | null
  kind: FileKind
  sent: File
  contentType: FileType
}

/**
 * Attach a file: the row first, then the bytes, so a storage that fails takes the row back with the transaction. The
 * same request again changes nothing; another file under its id, or one taken off since, is `taken`.
 */
export async function attachFile({ id, patientId, visitId, kind, sent, contentType }: NewFile) {
  const { db, actor } = practiceContext()
  const bytes = new Uint8Array(await sent.arrayBuffer())
  const sha256 = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex')
  const row = { patientId, encounterId: visitId, kind, sha256, originalName: endOf(sent.name.trim()) || null }
  const added = await db
    .insert(file)
    .values({ id, ...row, storageKey: keyOf(id), contentType, sizeBytes: bytes.byteLength, uploadedBy: actor.id })
    .onConflictDoNothing({ target: file.id })
    .returning({ id: file.id })
  if (added.length > 0) {
    await storeObject({ key: keyOf(id), bytes, contentType, sha256 })
    return 'attached'
  }
  const [stored] = await db.select().from(file).where(eq(file.id, id))
  const same =
    stored &&
    !stored.removedAt &&
    Object.entries(row).every(([column, value]) => stored[column as keyof typeof row] === value)
  return same ? 'attached' : 'taken'
}

const standing = (patientId: string, id: string) =>
  and(eq(file.id, id), eq(file.patientId, patientId), isNull(file.removedAt))

/** A link to a file of the patient's, or undefined when there is none, or it was taken off. */
export async function linkToFile(patientId: string, id: string) {
  const { db } = practiceContext()
  const [found] = await db.select({ key: file.storageKey }).from(file).where(standing(patientId, id))
  return found && linkToObject(found.key)
}

/** Take a file off as the actor (IN-1); taking it off twice changes nothing. */
export async function removeFile(patientId: string, id: string): Promise<'removed' | 'missing'> {
  const { db, actor } = practiceContext()
  const removed = await db
    .update(file)
    .set({ removedAt: sql`now()`, removedBy: actor.id })
    .where(standing(patientId, id))
    .returning({ id: file.id })
  if (removed.length > 0) return 'removed'
  const [stored] = await db
    .select({ id: file.id })
    .from(file)
    .where(and(eq(file.id, id), eq(file.patientId, patientId)))
  return stored ? 'removed' : 'missing'
}
