/**
 * The public interface of the Prescription & Dispensing module (spec 0001, "Repository layout"): a visit's
 * prescriptions read, a draft created with its first line, its lines changed, issued under the care relationship it is
 * given, and cancelled with a reason; the draft Cancel visit takes with it (#43); Dispense (#45); and what is given in
 * the room (#46). The medicines dispensed by week, for the operator's counts (#121). Every other function runs in the
 * request's transaction. It never calls the Clinical Record module, which calls it (spec #41, "Modules and direction").
 */
export {
  type AdministrationView,
  dosesGiven,
  drugGiven,
  type GivenInput,
  type GivenMedicine,
  type GiveOutcome,
  give,
  visitAdministrations,
  whatWasGiven,
} from './administrations.js'
export { medicinesDispensed } from './dispensed-by-week.js'
export { type DispenseOutcome, dispense } from './dispenses.js'
export type { DoseWorking } from './dose-calculations.js'
export {
  addLine,
  type CancelOutcome,
  type CreateOutcome,
  cancelDraftPrescription,
  cancelPrescription,
  changeLine,
  createPrescription,
  issuePrescription,
  type LineInput,
  type LineOutcome,
  type NewLine,
  type PrescriptionChange,
  type PrescriptionView,
  prescribedProducts,
  readPrescription,
  removeLine,
  visitOfPrescription,
  visitPrescriptions,
} from './prescriptions.js'
