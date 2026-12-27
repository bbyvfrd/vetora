import { z } from 'zod'
import { Descriptions } from './descriptions.js'
import { Invoice } from './invoices.js'
import { Language } from './me.js'
import { BreedNames, Names, Sex } from './patients.js'
import { PracticePath } from './practice.js'
import { Prescription } from './prescriptions.js'
import { LogoImage } from './settings.js'
import { ClientName, StaffName } from './visit-parts.js'
import { VisitDiagnosis } from './visit-record.js'

/**
 * What the clinic prints for a client (spec #95; ADR 0004, ADR 0018): what each document says, written by the API from
 * the record and shown by `packages/documents`, on screen and in the PDF alike; what is asked for; and what was issued.
 * Days and times in it are the clinic's own. Nothing in it is worked out by a screen.
 */

/** Raised when a sheet or its words change, so that an issued document says which it was printed from (packages/documents holds it to that). */
export const DOCUMENT_TEMPLATE_VERSION = 2

export const DOCUMENT_KINDS = [
  'prescription',
  'discharge_summary',
  'invoice',
  'vaccination_certificate',
  'consent_form',
] as const
export const DocumentKind = z.enum(DOCUMENT_KINDS)
export type DocumentKind = z.infer<typeof DocumentKind>

/** What a consent form is signed for (docs/domain.md §8, IN-2). */
export const CONSENT_SCOPES = ['surgery', 'anaesthesia', 'procedure', 'euthanasia'] as const
export const ConsentScope = z.enum(CONSENT_SCOPES)
export type ConsentScope = z.infer<typeof ConsentScope>

/** The longest the description of what a client consents to may be. */
export const CONSENT_PROCEDURE_MAX = 500

/** What a consent form is filled in with before it is printed. */
export const ConsentRequest = z.object({
  scope: ConsentScope,
  /** What will be done, in the vet's words. */
  procedure: z.string().trim().min(1).max(CONSENT_PROCEDURE_MAX),
})
export type ConsentRequest = z.infer<typeof ConsentRequest>

/** POST /api/p/{practiceId}/documents/contents request: which document, of what. */
export const DocumentRequest = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('prescription'), prescriptionId: z.uuid() }),
  z.object({ kind: z.literal('discharge_summary'), visitId: z.uuid() }),
  z.object({ kind: z.literal('invoice'), invoiceId: z.uuid() }),
  z.object({ kind: z.literal('vaccination_certificate'), patientId: z.uuid() }),
  z.object({
    kind: z.literal('consent_form'),
    patientId: z.uuid(),
    /** The visit it is signed at; null away from one. */
    visitId: z.uuid().nullable(),
    ...ConsentRequest.shape,
  }),
])
export type DocumentRequest = z.infer<typeof DocumentRequest>

/** The clinic as its letterhead has it. */
const Clinic = z.object({
  name: z.string(),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  taxId: z.string().nullable(),
  /** The logo beside the name, by the hash of its bytes, so that a new one makes a new document (ADR 0020); null for none. */
  logoHash: z.string().nullable(),
})

/** The client a document is for. */
const DocumentClient = ClientName.omit({ id: true }).extend({
  phone: z.string().nullable(),
  address: z.string().nullable(),
})

/** The animal a document is about, as fully as the record knows it. */
const DocumentPatient = z.object({
  name: z.string(),
  species: Names,
  breed: BreedNames.nullable(),
  sex: Sex,
  isNeutered: z.boolean(),
  birthDate: z.iso.date().nullable(),
  birthDateIsEstimate: z.boolean(),
  colour: z.string().nullable(),
  microchipNumber: z.string().nullable(),
})

/** What every document has. */
const common = {
  clinic: Clinic,
  /** It is not final: it prints with the word across the page, and cannot be issued. */
  isDraft: z.boolean(),
}

/** A medicine as a document names it, with how it is given. */
export const DocumentMedicine = Prescription.shape.lines.element.pick({
  id: true,
  names: true,
  strength: true,
  isControlled: true,
  unit: true,
  dose: true,
  route: true,
  frequency: true,
  days: true,
  quantity: true,
  note: true,
  suppliedByClinic: true,
})
export type DocumentMedicine = z.infer<typeof DocumentMedicine>

const PrescriptionContents = z.object({
  kind: z.literal('prescription'),
  ...common,
  /** Null while a draft. */
  issuedOn: z.iso.date().nullable(),
  veterinarian: z.string(),
  client: DocumentClient,
  patient: DocumentPatient,
  /** The visit's last weight, or the animal's; null when it was never weighed. */
  weightKg: z.number().positive().nullable(),
  medicines: z.array(DocumentMedicine),
})
export type PrescriptionContents = z.infer<typeof PrescriptionContents>

const DischargeContents = z.object({
  kind: z.literal('discharge_summary'),
  ...common,
  visitOn: z.iso.date(),
  veterinarian: z.string(),
  client: DocumentClient,
  patient: DocumentPatient,
  /** Taken at the visit; null when it was not. */
  weightKg: z.number().positive().nullable(),
  temperatureC: z.number().positive().nullable(),
  diagnoses: z.array(VisitDiagnosis.pick({ text: true, kind: true })),
  /** The note's sections, as they read after the visit's amendments (CR-1); blank for nothing. */
  diagnosis: z.string(),
  treatment: z.string(),
  recommendations: z.string(),
  /** From the visit's issued prescriptions, never typed (docs/domain.md §7.4). */
  medicines: z.array(DocumentMedicine),
  /** The next appointment, or the recheck the visit asked for; null for neither. */
  nextVisit: z
    .object({
      on: z.iso.date(),
      /** Null for a recheck nobody booked yet. */
      at: z.iso.time({ precision: -1 }).nullable(),
      /** What the appointment is, and what the recheck is for. */
      type: Names.nullable(),
      reason: z.string().nullable(),
    })
    .nullable(),
})
export type DischargeContents = z.infer<typeof DischargeContents>

const InvoiceContents = z.object({
  kind: z.literal('invoice'),
  ...common,
  ...Invoice.pick({
    number: true,
    currency: true,
    subtotalMinor: true,
    discount: true,
    totalMinor: true,
    paidMinor: true,
    remainderMinor: true,
  }).shape,
  /** Null while a draft. */
  issuedOn: z.iso.date().nullable(),
  /** Null for a sale to somebody nobody named. */
  client: DocumentClient.nullable(),
  /** Null for a sale. */
  patient: DocumentPatient.nullable(),
  veterinarian: z.string().nullable(),
  lines: z.array(
    Invoice.shape.lines.element
      .pick({
        id: true,
        description: true,
        quantity: true,
        unit: true,
        unitPriceMinor: true,
        grossMinor: true,
        discount: true,
        totalMinor: true,
      })
      .extend({
        /** The batch of a vaccine; the client has no use for any other. */
        batchNumber: z.string().nullable(),
      }),
  ),
})
export type InvoiceContents = z.infer<typeof InvoiceContents>

const CertificateContents = z.object({
  kind: z.literal('vaccination_certificate'),
  ...common,
  issuedOn: z.iso.date(),
  /** Whoever prints it, when they are a vet; null leaves the line for one. */
  veterinarian: z.string().nullable(),
  client: DocumentClient.nullable(),
  patient: DocumentPatient,
  /** The last given first. */
  vaccinations: z.array(
    z.object({
      id: z.uuid(),
      givenOn: z.iso.date(),
      protocol: Descriptions,
      /** What was given; null when the passport did not say. */
      product: Descriptions.nullable(),
      batchNumber: z.string().nullable(),
      nextDueOn: z.iso.date().nullable(),
      /** Null for one given elsewhere. */
      veterinarian: z.string().nullable(),
    }),
  ),
})
export type CertificateContents = z.infer<typeof CertificateContents>

const ConsentContents = z.object({
  kind: z.literal('consent_form'),
  ...common,
  issuedOn: z.iso.date(),
  /** Whoever prints it, when they are a vet; null leaves the line for one. */
  veterinarian: z.string().nullable(),
  client: DocumentClient.nullable(),
  patient: DocumentPatient,
  scope: ConsentScope,
  procedure: z.string(),
})
export type ConsentContents = z.infer<typeof ConsentContents>

/** What a document says, whatever the language it is printed in. */
export const DocumentContents = z.discriminatedUnion('kind', [
  PrescriptionContents,
  DischargeContents,
  InvoiceContents,
  CertificateContents,
  ConsentContents,
])
export type DocumentContents = z.infer<typeof DocumentContents>

/** POST /api/p/{practiceId}/documents/contents response: what the document would say now. */
export const DocumentPreview = z.object({
  contents: DocumentContents,
  /** The client's own, or the practice's for a sale to nobody: what the document starts in. */
  language: Language,
  /** The logo `clinic.logoHash` names. */
  logo: LogoImage.nullable(),
})
export type DocumentPreview = z.infer<typeof DocumentPreview>

/** POST /api/p/{practiceId}/documents request: the document to issue, and the language it is printed in. */
export const DocumentIssue = z.object({ document: DocumentRequest, language: Language })
export type DocumentIssue = z.infer<typeof DocumentIssue>

/** What the renderer is sent, and answers with a PDF (apps/renderer). It refuses a version that is not its own. */
export const RenderRequest = z.object({
  contents: DocumentContents,
  language: Language,
  templateVersion: z.number().int().positive(),
  /** The logo `clinic.logoHash` names, since the renderer reaches no storage. */
  logo: LogoImage.nullable(),
})
export type RenderRequest = z.infer<typeof RenderRequest>

/** A document as it was issued, which stays as it was. */
export const IssuedDocument = z.object({
  id: z.uuid(),
  kind: DocumentKind,
  language: Language,
  issuedAt: z.iso.datetime(),
  issuedBy: StaffName,
  visitId: z.uuid().nullable(),
  /** The invoice's number; null for any other document. */
  invoiceNumber: z.string().nullable(),
})
export type IssuedDocument = z.infer<typeof IssuedDocument>

/** GET /api/p/{practiceId}/documents query: whose; one of the three. */
export const DocumentQuery = z
  .object({ patientId: z.uuid().optional(), visitId: z.uuid().optional(), invoiceId: z.uuid().optional() })
  .refine((of) => Object.values(of).filter(Boolean).length === 1, { message: 'one of the three' })
export type DocumentQuery = z.infer<typeof DocumentQuery>

/** GET /api/p/{practiceId}/documents response: what was issued, the newest first. */
export const DocumentList = z.object({ documents: z.array(IssuedDocument) })
export type DocumentList = z.infer<typeof DocumentList>

/** The path of an issued document. */
export const DocumentPath = PracticePath.extend({ documentId: z.uuid() })
export type DocumentPath = z.infer<typeof DocumentPath>
