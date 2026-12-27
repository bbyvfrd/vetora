/**
 * The public interface of the Patient module (spec 0001, "Repository layout"): the species and breeds, a patient
 * registered with its owner, and the patients a client owns (#21); what a patient header shows, and names by id
 * (#22); the patients a text finds, one read in full with its owners, its problems and its alerts (#84), and what is
 * corrected of it (#85); the animals of a clinic's own list (#109). Every function runs in the request's transaction, but speciesIdsByCode(), which a command
 * calls (#42).
 */
export { type Alert, alertsOf, clearAlert, setAlert } from './alerts.js'
export { type BroughtBreed, type BroughtPatient, bringPatients, patientsToMatch } from './brought.js'
export { findPatients, patientsById } from './find.js'
export {
  addBreed,
  type BreedInput,
  type BreedOutcome,
  holdPatient,
  isAlive,
  isSpecies,
  listSpecies,
  mayBring,
  type OwnedPatient,
  type PatientDetails,
  type PatientInput,
  type PatientOutcome,
  type PatientRefusal,
  patientCard,
  patientNames,
  patientsOwnedBy,
  registerPatient,
  speciesIdsByCode,
  speciesOf,
} from './patients.js'
export { addProblem, changeProblem, problemsOf } from './problems.js'
export { changeDetails, changeLife, changeOwner, ownersOf, type PatientChange, readPatient } from './record.js'
