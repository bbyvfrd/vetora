import { amendedNote, can, DocumentContents, type DocumentRequest } from '@vetora/contracts'
import { invoiceById } from '../modules/billing/index.js'
import { readClient } from '../modules/client/index.js'
import {
  amendmentsOf,
  diagnosesOf,
  doseWeight,
  readEncounter,
  standingVisit,
  visitObservations,
  visitsById,
} from '../modules/clinical-record/index.js'
import { ownersOf, readPatient } from '../modules/patient/index.js'
import { readPrescription, visitPrescriptions, whatWasGiven } from '../modules/prescription-dispensing/index.js'
import { recordsOf, schedulesOf } from '../modules/preventive-care/index.js'
import { appointmentsOf } from '../modules/scheduling/index.js'
import { type DocumentOf, letterhead } from '../platform/documents.js'
import { readPracticeToday, wallClock } from '../platform/practice-day.js'
import { practiceContext } from '../platform/request-context.js'
import { visitRecheck } from './due.js'
import { invoiceAsJson } from './invoices.js'

/**
 * What each document says, read from the record as it stands (spec #95, ADR 0018): the one place that puts one
 * together, for the preview and for what is issued. Days and times are the clinic's.
 */

type Letterhead = Awaited<ReturnType<typeof letterhead>>
type Request<K extends DocumentRequest['kind']> = Extract<DocumentRequest, { kind: K }>

/** What a document says, what it is of, and why it cannot be issued though it can be read. */
export type Composed = {
  contents: DocumentContents
  of: DocumentOf
  language: Letterhead['language']
  /** Nothing to certify. */
  empty?: boolean
}
/** `missing` for a thing that is not there; `withdrawn` for a prescription cancelled, an invoice void or discarded. */
export type Refusal = 'missing' | 'withdrawn'

const nothing: DocumentOf = {
  patientId: null,
  clientId: null,
  encounterId: null,
  prescriptionId: null,
  invoiceId: null,
}

const dayOf = (instant: Date | null, timeZone: string) => instant && wallClock(instant, timeZone).on

/** Of the branch somebody prints at, for what no branch wrote. */
const letterheadHere = () => letterhead(practiceContext().location.id)

/** Who prints it, on the line a vet signs; nobody when they are not one. */
const signingVet = ({ printedBy }: Letterhead) =>
  can(practiceContext().actor.roles, 'conductEncounter') ? printedBy : null

/** The patient and the client of a visit; the keys hold both, which are never deleted (IN-6). */
async function parties(visit: { patientId: string; clientId: string }) {
  const [patient, client] = await Promise.all([readPatient(visit.patientId), readClient(visit.clientId)])
  if (!patient || !client) throw new Error('a visit names a patient or a client that is not there')
  return { patient, client }
}

async function prescriptionContents({ prescriptionId }: Request<'prescription'>) {
  const prescription = await readPrescription(prescriptionId)
  const visit = prescription && (await readEncounter(prescription.visitId))
  if (!visit) return 'missing'
  if (prescription.status === 'cancelled') return 'withdrawn'
  const { clinic, timeZone } = await letterhead(visit.locationId)
  const { patient, client } = await parties(visit)
  const weight = await doseWeight(visit)
  return {
    contents: {
      kind: 'prescription',
      clinic,
      isDraft: prescription.status === 'draft',
      issuedOn: dayOf(prescription.issuedAt, timeZone),
      veterinarian: prescription.prescriber.displayName,
      client,
      patient,
      weightKg: weight?.kg ?? null,
      medicines: prescription.lines,
    },
    of: { ...nothing, patientId: patient.id, clientId: client.id, encounterId: visit.id, prescriptionId },
    language: client.preferredLanguage,
  } as const
}

/** The patient's next appointment, or the recheck the visit asked for while it stands. */
async function nextVisitOf(visit: { id: string; patientId: string }, timeZone: string) {
  const [booked, { recheck }] = await Promise.all([appointmentsOf(visit.patientId), visitRecheck(visit)])
  const now = new Date()
  const next = booked.find(({ status, startsAt }) => status !== 'waiting' && startsAt > now)
  if (next) return { ...wallClock(next.startsAt, timeZone), type: next.type.name, reason: null }
  return recheck ? { on: recheck.dueOn, at: null, type: null, reason: recheck.recheck?.reason ?? null } : null
}

async function dischargeContents({ visitId }: Request<'discharge_summary'>) {
  const visit = await readEncounter(visitId)
  if (!visit) return 'missing'
  const { clinic, timeZone } = await letterhead(visit.locationId)
  const { patient, client } = await parties(visit)
  const [diagnoses, amendments, readings, prescriptions, nextVisit] = await Promise.all([
    diagnosesOf([visitId]),
    amendmentsOf([visitId]),
    visitObservations(visitId),
    visitPrescriptions(visitId),
    nextVisitOf(visit, timeZone),
  ])
  // The later readings follow the earlier.
  const last = (kind: 'weight' | 'temperature') => readings?.findLast((reading) => reading.kind === kind)?.value ?? null
  const { diagnosis, treatment, recommendations } = amendedNote({
    note: visit.note,
    amendments: (amendments.get(visitId) ?? []).map(({ amendedAt, ...amendment }) => ({
      ...amendment,
      amendedAt: amendedAt.toISOString(),
    })),
  })
  return {
    contents: {
      kind: 'discharge_summary',
      clinic,
      isDraft: visit.status === 'draft',
      visitOn: wallClock(visit.startedAt, timeZone).on,
      veterinarian: visit.veterinarian.displayName,
      client,
      patient,
      weightKg: last('weight'),
      temperatureC: last('temperature'),
      diagnoses: diagnoses.get(visitId) ?? [],
      diagnosis,
      treatment,
      recommendations,
      medicines: prescriptions.filter(({ status }) => status === 'issued').flatMap(({ lines }) => lines),
      nextVisit,
    },
    of: { ...nothing, patientId: patient.id, clientId: client.id, encounterId: visitId },
    language: client.preferredLanguage,
  } as const
}

async function invoiceContents({ invoiceId }: Request<'invoice'>) {
  const view = await invoiceById(invoiceId)
  if (!view) return 'missing'
  if (view.status === 'void' || view.status === 'discarded') return 'withdrawn'
  const { clinic, timeZone, language } = await letterhead(view.locationId)
  const [visit, patient, client, schedules] = await Promise.all([
    view.visitId ? readEncounter(view.visitId) : undefined,
    view.patientId ? readPatient(view.patientId) : undefined,
    view.clientId ? readClient(view.clientId) : undefined,
    schedulesOf(view.lines.flatMap(({ actId }) => actId ?? [])),
  ])
  const isVaccine = (actId: string | null) => schedules.get(actId ?? '')?.protocol.kind === 'vaccine'
  const invoice = invoiceAsJson(view)
  return {
    contents: {
      ...invoice,
      kind: 'invoice',
      clinic,
      isDraft: view.status === 'draft',
      issuedOn: dayOf(view.issuedAt, timeZone),
      client: client ?? null,
      patient: patient ?? null,
      veterinarian: visit?.veterinarian.displayName ?? null,
      lines: invoice.lines.map((line) => ({
        ...line,
        batchNumber: isVaccine(line.actId) ? (line.batches[0]?.number ?? null) : null,
      })),
    },
    of: { ...nothing, patientId: view.patientId, clientId: view.clientId, encounterId: view.visitId, invoiceId },
    language: client?.preferredLanguage ?? language,
  } as const
}

/** An animal and who owns it today, for a document no visit's client is behind. */
async function owned(patientId: string) {
  const patient = await readPatient(patientId)
  if (!patient) return undefined
  const { owner } = await ownersOf(patientId)
  return { patient, client: (owner && (await readClient(owner.clientId))) ?? null }
}

async function certificateContents({ patientId }: Request<'vaccination_certificate'>) {
  const head = await letterheadHere()
  const { clinic, language } = head
  const found = await owned(patientId)
  if (!found) return 'missing'
  const { patient, client } = found
  const records = (await recordsOf(patientId)).filter(({ protocol }) => protocol.kind === 'vaccine')
  const [medicines, visits] = await Promise.all([
    whatWasGiven(records.flatMap(({ given }) => given?.administrationId ?? [])),
    visitsById(records.flatMap(({ given }) => given?.visitId ?? [])),
  ])
  return {
    contents: {
      kind: 'vaccination_certificate',
      clinic,
      isDraft: false,
      issuedOn: await readPracticeToday(),
      veterinarian: signingVet(head),
      client,
      patient,
      vaccinations: records.map(({ id, givenOn, nextDueOn, protocol, given, elsewhere }) => {
        const medicine = given && medicines.get(given.administrationId)
        const { product } = elsewhere
        return {
          id,
          givenOn,
          nextDueOn,
          protocol: protocol.name,
          product: medicine ? medicine.names : product ? { az: product, ru: product, en: product } : null,
          batchNumber: medicine ? medicine.batch.number : elsewhere.batchNumber,
          // An assistant may give it: the vet of the visit answers for it.
          veterinarian: visits.get(given?.visitId ?? '')?.veterinarianName ?? null,
        }
      }),
    },
    of: { ...nothing, patientId, clientId: client?.id ?? null },
    language: client?.preferredLanguage ?? language,
    empty: records.length === 0,
  } as const
}

async function consentContents({ patientId, visitId, scope, procedure }: Request<'consent_form'>) {
  const head = await letterheadHere()
  const { clinic, language } = head
  const found = await owned(patientId)
  if (!found || (visitId && (await standingVisit(visitId))?.patientId !== patientId)) return 'missing'
  const { patient, client } = found
  return {
    contents: {
      kind: 'consent_form',
      clinic,
      isDraft: false,
      issuedOn: await readPracticeToday(),
      veterinarian: signingVet(head),
      client,
      patient,
      scope,
      procedure,
    },
    of: { ...nothing, patientId, clientId: client?.id ?? null, encounterId: visitId },
    language: client?.preferredLanguage ?? language,
  } as const
}

function composed(asked: DocumentRequest) {
  switch (asked.kind) {
    case 'prescription':
      return prescriptionContents(asked)
    case 'discharge_summary':
      return dischargeContents(asked)
    case 'invoice':
      return invoiceContents(asked)
    case 'vaccination_certificate':
      return certificateContents(asked)
    case 'consent_form':
      return consentContents(asked)
  }
}

/** What the document asked for would say now, and the language it starts in; or why there is none. */
export async function composeDocument(asked: DocumentRequest): Promise<Composed | Refusal> {
  const document = await composed(asked)
  if (typeof document === 'string') return document
  // The contract keeps what a document says and drops the rest of the rows it was read from: ids, notes, prices of acts.
  return { ...document, contents: DocumentContents.parse(document.contents) }
}
