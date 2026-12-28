/**
 * The public interface of the Clinical Record module (spec 0001, "Repository layout"): a visit started, read, its note
 * saved, completed or cancelled (with its draft invoice, #25, and its draft prescription, #43), and the day's visits at
 * a location (#22); the care relationship a prescription is issued under (#43); a vital sign recorded on a visit, the
 * visit's readings, and the patient's last weight (#23); visits by id, for the controlled drug register (#56);
 * a weight taken in the Queue, and the visit an appointment led to (#80, #81); a patient's visits and weights over time,
 * and who was seen last (#84); a visit's diagnoses, and what is said of it once it is completed (#86). The visits completed by week, for
 * the operator's counts (#121). Every other function runs in the request's transaction.
 */

export { amendmentsOf, amendVisit } from './amendments.js'
export { visitsCompleted } from './completed-visits.js'
export { addDiagnosis, diagnosesOf, removeDiagnosis, storedDiagnosis } from './diagnoses.js'
export {
  type CancelOutcome,
  type ChangeOutcome,
  cancelEncounter,
  completeEncounter,
  holdVisit,
  type NoteText,
  readEncounter,
  renewVisitCareRelationship,
  type StartOutcome,
  saveNote,
  standingVisit,
  startEncounter,
  startedVisit,
  visitOfAppointment,
  visitsById,
  visitsToday,
} from './encounters.js'
export { lastSeen, patientsSeenLast, visitsOf, weightsOf } from './history.js'
export {
  type DoseWeight,
  doseWeight,
  lastWeight,
  type ObservationKind,
  type ObservationRow,
  type RecordOutcome,
  recordObservation,
  visitObservations,
  weighArrival,
  weightsOfArrivals,
} from './observations.js'
