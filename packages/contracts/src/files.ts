import { z } from 'zod'
import { PatientPath } from './patients.js'
import { StaffName } from './visit-parts.js'

/** The files of a patient (#87; spec #83, stories 12 and 13; ADR 0016): lab results, photos, signed consents. */

/** What a file is; the kinds a printed page or an import needs arrive with those (spec 0002, "Documents and files"). */
export const FILE_KINDS = ['photo', 'lab_pdf', 'consent_scan', 'document', 'other'] as const
export const FileKind = z.enum(FILE_KINDS)
export type FileKind = z.infer<typeof FileKind>

/** What may be attached, told by a file's first bytes and never by its name or what its sender says it is. */
export const FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const
export type FileType = (typeof FILE_TYPES)[number]

export const FILE_MAX_MB = 20
export const FILE_MAX_BYTES = FILE_MAX_MB * 1024 * 1024

/** How long a link to a file works. */
export const FILE_LINK_SECONDS = 300

/** A file of a patient. */
export const PatientFile = z.object({
  id: z.uuid(),
  kind: FileKind,
  /** The name it had on the computer it came from; empty when it had none. */
  name: z.string(),
  contentType: z.enum(FILE_TYPES),
  sizeBytes: z.number().int().positive(),
  /** The visit it belongs to; null for a file of the patient alone. */
  visitId: z.uuid().nullable(),
  uploadedAt: z.iso.datetime(),
  uploadedBy: StaffName,
})
export type PatientFile = z.infer<typeof PatientFile>

/** GET /api/p/{practiceId}/patients/{patientId}/files response, and what attaching or taking one off answers: the newest first. */
export const FileList = z.object({ files: z.array(PatientFile) })
export type FileList = z.infer<typeof FileList>

/** The path of a file: its id is a UUID v7 the client generates. */
export const FilePath = PatientPath.extend({ fileId: z.uuidv7() })
export type FilePath = z.infer<typeof FilePath>

/** PUT /api/p/{practiceId}/patients/{patientId}/files/{fileId} request, sent as a form. */
export const NewFile = z.object({
  file: z.file().meta({ type: 'string', format: 'binary' }),
  kind: FileKind,
  /** A visit of this patient; left out for none. */
  visitId: z.uuid().optional(),
})
export type NewFile = z.infer<typeof NewFile>

/** GET …/files/{fileId}/link response: where the file is read from, for five minutes. */
export const FileLink = z.object({ url: z.url(), expiresAt: z.iso.datetime() })
export type FileLink = z.infer<typeof FileLink>
