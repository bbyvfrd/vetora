import { z } from 'zod'
import { StaffName, VisitPath } from './visit-parts.js'

/**
 * What a visit concluded beside its note, and what is said of it after it is completed (#86; spec #83, stories 10 and
 * 11; ADR 0016): its diagnoses as a list, frozen with the visit, and its amendments, which never change it (CR-1).
 */

/** How sure the vet is: a working diagnosis reads as preliminary, a definitive one as final (docs/domain.md §7.3). */
export const DIAGNOSIS_KINDS = ['working', 'definitive'] as const

export const DIAGNOSIS_TEXT_MAX = 200

/** One of a visit's diagnoses. */
export const VisitDiagnosis = z.object({
  id: z.uuid(),
  text: z.string(),
  kind: z.enum(DIAGNOSIS_KINDS),
  /** The problem it opened on the patient's list; null for none. */
  problemId: z.uuid().nullable(),
})
export type VisitDiagnosis = z.infer<typeof VisitDiagnosis>

/** The path of a diagnosis: its id is a UUID v7 the client generates. */
export const DiagnosisPath = VisitPath.extend({ diagnosisId: z.uuidv7() })
export type DiagnosisPath = z.infer<typeof DiagnosisPath>

/** PUT /api/p/{practiceId}/visits/{visitId}/diagnoses/{diagnosisId} request. */
export const NewDiagnosis = z.object({
  text: z.string().trim().min(1).max(DIAGNOSIS_TEXT_MAX),
  kind: z.enum(DIAGNOSIS_KINDS),
  /** Puts it on the patient's problem list too, under this id, a UUID v7 the client generates; null leaves it off. */
  problemId: z.uuidv7().nullable(),
})
export type NewDiagnosis = z.infer<typeof NewDiagnosis>

/** What adding a diagnosis or taking one off answers: the visit's, in the order they were made. */
export const DiagnosisList = z.object({ diagnoses: z.array(VisitDiagnosis) })
export type DiagnosisList = z.infer<typeof DiagnosisList>

/** What an amendment is about: a section of the note, or `other` for something that belongs to none of them. */
export const AMENDMENT_SECTIONS = [
  'reasonForVisit',
  'anamnesis',
  'examination',
  'diagnosis',
  'treatment',
  'recommendations',
  'other',
] as const
export const AmendmentSection = z.enum(AMENDMENT_SECTIONS)
export type AmendmentSection = z.infer<typeof AmendmentSection>

export const AMENDMENT_TEXT_MAX = 20_000
export const AMENDMENT_REASON_MAX = 500

/** One amendment of a completed visit. */
export const VisitAmendment = z.object({
  id: z.uuid(),
  section: AmendmentSection,
  /** What the section said until then; empty for nothing, and for `other`. */
  priorText: z.string(),
  newText: z.string(),
  reason: z.string(),
  author: StaffName,
  amendedAt: z.iso.datetime(),
})
export type VisitAmendment = z.infer<typeof VisitAmendment>

/** The path of an amendment: its id is a UUID v7 the client generates. */
export const AmendmentPath = VisitPath.extend({ amendmentId: z.uuidv7() })
export type AmendmentPath = z.infer<typeof AmendmentPath>

/** Sections a visit is never without: a completed one has a reason, and an addition says something. */
const NEVER_BLANK: readonly AmendmentSection[] = ['reasonForVisit', 'other']

/** PUT /api/p/{practiceId}/visits/{visitId}/amendments/{amendmentId} request. */
export const NewAmendment = z
  .object({
    section: AmendmentSection,
    /** What the screen showed the section to say: refused with 409 when it says something else by now. */
    priorText: z.string().max(AMENDMENT_TEXT_MAX),
    newText: z.string().trim().max(AMENDMENT_TEXT_MAX),
    reason: z.string().trim().min(1).max(AMENDMENT_REASON_MAX),
  })
  .refine(({ section, newText }) => newText !== '' || !NEVER_BLANK.includes(section), {
    path: ['newText'],
    params: { code: 'blank' },
  })
  .refine(({ priorText, newText }) => newText !== priorText.trim(), {
    path: ['newText'],
    params: { code: 'unchanged' },
  })
export type NewAmendment = z.infer<typeof NewAmendment>

/** What an amendment answers: every one of the visit's, the oldest first. */
export const AmendmentList = z.object({ amendments: z.array(VisitAmendment) })
export type AmendmentList = z.infer<typeof AmendmentList>
