import { z } from 'zod'
import { Existing, NewClient, OwnedPatient, PatientFields } from './clients.js'
import { Currency, MinorUnits } from './invoices.js'
import { Language } from './me.js'
import { ALERT_KINDS, BreedNames, LifeStatus, Names, PatientAlert, PatientPath, Sex } from './patients.js'
import { CalendarDay } from './practice.js'
import { AppointmentStatus } from './schedule.js'
import { ClientName, StaffName } from './visit-parts.js'
import { DIAGNOSIS_TEXT_MAX } from './visit-record.js'
import { VisitStatus } from './visits.js'

/**
 * An animal's page (spec #83; CR-6, PT-1, PT-4): the patients a text finds, and everything about one of them but its
 * files, with the problems and alerts kept there. Names and phones travel in bodies, never in a URL.
 */

/** POST /api/p/{practiceId}/patients/search request: part of the animal's name or microchip, or of its owner's name or phone. Blank for those seen last. */
export const PatientSearch = z.object({ text: z.string().trim().max(100) })
export type PatientSearch = z.infer<typeof PatientSearch>

/** The most patients one search answers. */
export const PATIENTS_FOUND_MAX = 50

/** A client as a patient's owner. */
const Owner = ClientName.extend({
  /** The primary phone, as it was typed. */
  phone: z.string().nullable(),
})

/** POST /api/p/{practiceId}/patients/search response. */
export const PatientsFound = z.object({
  /** By name, or the last seen first when nothing was typed. */
  patients: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      species: Names,
      breed: BreedNames.nullable(),
      sex: Sex,
      lifeStatus: LifeStatus,
      /** The owner today. */
      owner: Owner.nullable(),
      /** When their last visit started, a UTC instant; null when they were never seen. */
      lastSeenAt: z.iso.datetime().nullable(),
    }),
  ),
  /** Whether there are more than `PATIENTS_FOUND_MAX`, which a longer text would narrow. */
  more: z.boolean(),
})
export type PatientsFound = z.infer<typeof PatientsFound>

/** active, or resolved, which a visit may have done; it can be active again. */
export const PROBLEM_STATUSES = ['active', 'resolved'] as const
export const ProblemStatus = z.enum(PROBLEM_STATUSES)
export type ProblemStatus = z.infer<typeof ProblemStatus>

/** The longest a problem's title, which may be a diagnosis's words, its note, and an alert may be. */
export const PROBLEM_TITLE_MAX = DIAGNOSIS_TEXT_MAX
export const PROBLEM_NOTE_MAX = 2000
/** Short enough to read at a glance beside the animal's name. */
export const ALERT_TEXT_MAX = 120

const ProblemTitle = z.string().trim().min(1).max(PROBLEM_TITLE_MAX)
/** Blank for none. */
const ProblemNote = z.string().trim().max(PROBLEM_NOTE_MAX)
/** The visit it is said at; null away from one. */
const AtVisit = z.uuid().nullable()

/** A problem on the patient's list (CR-6). */
export const PatientProblem = z.object({
  id: z.uuid(),
  /** What the next change sends back in `If-Match`. */
  version: z.number().int().positive(),
  title: z.string(),
  /** Blank for none. */
  note: z.string(),
  status: ProblemStatus,
  /** UTC instants. */
  openedAt: z.iso.datetime(),
  resolvedAt: z.iso.datetime().nullable(),
  /** The visits it was opened and resolved at; null away from one. */
  openedAtVisitId: z.uuid().nullable(),
  resolvedAtVisitId: z.uuid().nullable(),
})
export type PatientProblem = z.infer<typeof PatientProblem>

/** What every change to a patient's problems answers: the list as it now stands, the active ones first. */
export const ProblemList = z.object({ problems: z.array(PatientProblem) })
export type ProblemList = z.infer<typeof ProblemList>

/** The path of a problem: its id is a UUID v7 the client generates. */
export const ProblemPath = PatientPath.extend({ problemId: z.uuidv7() })
export type ProblemPath = z.infer<typeof ProblemPath>

/** PUT /api/p/{practiceId}/patients/{patientId}/problems/{problemId} request. */
export const NewProblem = z.object({ title: ProblemTitle, note: ProblemNote, visitId: AtVisit })
export type NewProblem = z.infer<typeof NewProblem>

/** PUT /api/p/{practiceId}/patients/{patientId}/problems/{problemId}/entry request: the problem as it should stand. */
export const ProblemChange = z.object({
  title: ProblemTitle,
  note: ProblemNote,
  status: ProblemStatus,
  /** Kept with a problem resolved by this change. */
  visitId: AtVisit,
})
export type ProblemChange = z.infer<typeof ProblemChange>

/** The path of an alert: its id is a UUID v7 the client generates. */
export const AlertPath = PatientPath.extend({ alertId: z.uuidv7() })
export type AlertPath = z.infer<typeof AlertPath>

/** PUT /api/p/{practiceId}/patients/{patientId}/alerts/{alertId} request. */
export const NewAlert = z.object({
  kind: z.enum(ALERT_KINDS),
  text: z.string().trim().min(1).max(ALERT_TEXT_MAX),
})
export type NewAlert = z.infer<typeof NewAlert>

/** What setting or clearing an alert answers: the patient's active ones. */
export const AlertList = z.object({ alerts: z.array(PatientAlert) })
export type AlertList = z.infer<typeof AlertList>

/** GET /api/p/{practiceId}/patients/{patientId} response. */
export const PatientRecord = z.object({
  id: z.uuid(),
  /** What the next change to the details or the life status sends back in `If-Match`. */
  version: z.number().int().positive(),
  name: z.string(),
  speciesId: z.uuid(),
  species: Names,
  breedId: z.uuid().nullable(),
  breed: BreedNames.nullable(),
  sex: Sex,
  isNeutered: z.boolean(),
  birthDate: CalendarDay.nullable(),
  birthDateIsEstimate: z.boolean(),
  colour: z.string().nullable(),
  microchipNumber: z.string().nullable(),
  passportNumber: z.string().nullable(),
  /** For the clinic. */
  notes: z.string().nullable(),
  lifeStatus: LifeStatus,
  deceasedOn: CalendarDay.nullable(),
  /** The owner today (PT-1), with what they owe across visits; the amount is null when nothing was ever charged. */
  owner: Owner.extend({
    from: CalendarDay,
    balance: z.object({ amountMinor: MinorUnits, currency: Currency }).nullable(),
  }).nullable(),
  /** Who had the animal before, the latest first (PT-1). */
  earlierOwners: z.array(ClientName.extend({ from: CalendarDay, to: CalendarDay })),
  alerts: z.array(PatientAlert),
  problems: ProblemList.shape.problems,
  /** Every weight, the oldest first (PT-2). */
  weights: z.array(z.object({ id: z.uuid(), kg: z.number(), occurredAt: z.iso.datetime() })),
  /** Every visit that was not cancelled, the newest first. */
  visits: z.array(
    z.object({
      id: z.uuid(),
      status: VisitStatus,
      startedAt: z.iso.datetime(),
      veterinarian: StaffName,
      /** Blank for none yet. */
      reasonForVisit: z.string(),
      diagnosis: z.string(),
    }),
  ),
  /** What is booked from today on, at any location, the next first. */
  appointments: z.array(
    z.object({
      id: z.uuid(),
      status: AppointmentStatus,
      startsAt: z.iso.datetime(),
      type: Names,
      veterinarian: StaffName,
    }),
  ),
})
export type PatientRecord = z.infer<typeof PatientRecord>

/** What a change to a patient answers. */
export const PatientVersion = z.object({ id: z.uuid(), version: z.number().int().positive() })
export type PatientVersion = z.infer<typeof PatientVersion>

/** The longest a patient's notes may be. */
export const PATIENT_NOTES_MAX = 2000

/** PUT /api/p/{practiceId}/patients/{patientId}/details request: all of them, as they should stand. */
export const PatientDetails = PatientFields.extend({
  /** The animal's own passport, for travel. */
  passportNumber: z.string().trim().max(100).nullish(),
  /** For the clinic: how to hold them, what they are afraid of. */
  notes: z.string().trim().max(PATIENT_NOTES_MAX).nullish(),
})
export type PatientDetails = z.infer<typeof PatientDetails>

/** PUT /api/p/{practiceId}/patients/{patientId}/life request (PT-4). */
export const PatientLife = z.object({
  /** The day the patient died, not after today; null when they are alive after all. */
  deceasedOn: CalendarDay.nullable(),
})
export type PatientLife = z.infer<typeof PatientLife>

/** The path of an owner's period (PT-1): its id is a UUID v7 the client generates. */
export const OwnershipPath = PatientPath.extend({ ownershipId: z.uuidv7() })
export type OwnershipPath = z.infer<typeof OwnershipPath>

/** PUT /api/p/{practiceId}/patients/{patientId}/owners/{ownershipId} request: who owns the patient from today. */
export const NewOwner = z.object({
  client: z.discriminatedUnion('type', [Existing, NewClient]),
  /** The owner the person read, whose period ends today; null for none. */
  insteadOf: z.uuid().nullable(),
})
export type NewOwner = z.infer<typeof NewOwner>

/** GET /api/p/{practiceId}/clients/{clientId} response: a client as they are registered, and their animals. */
export const ClientRecord = ClientName.extend({
  /** What the next change sends back in `If-Match`. */
  version: z.number().int().positive(),
  /** The primary phone, as it was typed. */
  phone: z.string().nullable(),
  preferredLanguage: Language,
  /** The animals they own today, the dead too. */
  patients: z.array(OwnedPatient.extend({ species: Names })),
})
export type ClientRecord = z.infer<typeof ClientRecord>

/** PUT /api/p/{practiceId}/clients/{clientId}/details request. */
export const ClientDetails = NewClient.omit({ type: true, id: true })
export type ClientDetails = z.infer<typeof ClientDetails>
