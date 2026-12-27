import { z } from 'zod'

/** The five staff roles (docs/domain.md §3): what a member of a practice is, one role or several at once. */
export const STAFF_ROLES = ['manager', 'veterinarian', 'assistant', 'receptionist', 'groomer'] as const
export const StaffRole = z.enum(STAFF_ROLES)
export type StaffRole = z.infer<typeof StaffRole>

/** The staff roles among `held`, once each, in the order of STAFF_ROLES; anything else is dropped. */
export function orderRoles(held: readonly string[]): StaffRole[] {
  return STAFF_ROLES.filter((role) => held.includes(role))
}

/** A membership's roles as Better Auth stores them in `control.member.role`: comma joined, in the order of STAFF_ROLES. */
export function joinRoles(roles: readonly StaffRole[]): string {
  return orderRoles(roles).join(',')
}

/** The roles a membership's comma joined `role` holds; a value outside the five, which its check refuses, is dropped. */
export function parseRoles(joined: string): StaffRole[] {
  return orderRoles(joined.split(','))
}

/**
 * The permission matrix (spec #18 and spec #41, "Contracts"), defined once: each action and the roles that may
 * perform it. The API checks a route's action against the actor's roles before its handler runs (#21) and the web app
 * reads the same table to hide what would be refused; the database still holds CR-2 by trigger.
 */
export const permissions = {
  /** Register and edit clients and patients. */
  registerClientsAndPatients: ['receptionist', 'assistant', 'veterinarian', 'manager'],
  /** Set and clear an alert: whoever is bitten first writes it (spec #83). */
  keepAlerts: ['receptionist', 'assistant', 'veterinarian', 'manager'],
  /** Add a problem to a patient's list, resolve it, open it again (CR-6; spec #83). */
  keepProblems: ['assistant', 'veterinarian'],
  /** Read the Schedule and the Queue, book and change appointments, check clients in (spec #79); a groomer's with feature 23. */
  keepSchedule: ['receptionist', 'assistant', 'veterinarian', 'manager'],
  /** Name the rooms and say how long each type of appointment lasts (spec #79). */
  setUpSchedule: ['manager'],
  /** Record a weight, the one vital sign whoever is free takes (story 40). */
  recordWeight: ['receptionist', 'assistant', 'veterinarian'],
  /** Record the other vital signs and write the draft note of an Encounter (CR-2: an assistant writes, a vet completes). */
  recordVitalSignsAndNote: ['assistant', 'veterinarian'],
  /** Say what a completed visit should have said, whoever completed it (CR-1; spec #83). */
  amendVisits: ['veterinarian'],
  /** Attach a file to a patient or a visit, and take one off that was attached by mistake (#87). */
  attachFiles: ['receptionist', 'assistant', 'veterinarian', 'manager'],
  /** Start an Encounter as its veterinarian, complete it, cancel a draft one (CR-2). */
  conductEncounter: ['veterinarian'],
  /** Invoice an Encounter and take payment. */
  invoiceAndTakePayment: ['receptionist', 'assistant', 'veterinarian', 'manager'],
  /** Give a payment back, whole or in part (#63). */
  refundPayments: ['receptionist', 'manager'],
  /** Read the till's day and close it (#64). */
  closeDay: ['receptionist', 'manager'],
  /** Read what feature 5 shows: visits, clients, patients and invoices; a groomer reads none of it (story 72). */
  readRecords: ['manager', 'veterinarian', 'assistant', 'receptionist'],
  /** Write a prescription, issue it and cancel it; the database holds its issuer to a veterinarian too (spec #41). */
  prescribe: ['veterinarian'],
  /** Hand over a prescription's medicine from a lot (spec #41); the database holds what may be dispensed. */
  dispense: ['receptionist', 'assistant', 'veterinarian'],
  /** Hand over a controlled medicine, whose register the person signs by it (RX-4; #55). */
  dispenseControlled: ['assistant', 'veterinarian'],
  /** Give a medicine or use a consumable at a visit (spec #41, "Given in the room"). */
  give: ['assistant', 'veterinarian'],
  /** Work the due list, and write down what was given elsewhere (spec #90). */
  keepDueList: ['receptionist', 'assistant', 'veterinarian', 'manager'],
  /** Say how long until the next vaccination or treatment (spec #90). */
  keepProtocols: ['veterinarian', 'manager'],
  /** Read prescriptions, what was given, products and lots (spec #41). */
  readMedicines: ['manager', 'veterinarian', 'assistant', 'receptionist'],
  /** Issue a document for a client: a prescription on paper, a summary, an invoice, a form to sign (spec #95). */
  issueDocuments: ['receptionist', 'assistant', 'veterinarian', 'manager'],
  /** Receive, move, write off and count stock, controlled drugs too (spec #68). */
  keepStock: ['manager', 'assistant', 'veterinarian'],
  /** Read and print the controlled drug register (spec #54). */
  readRegister: ['manager', 'veterinarian'],
} as const satisfies Record<string, readonly StaffRole[]>

export type Action = keyof typeof permissions

/** Whether a member holding these roles may perform the action: any one role that may is enough. */
export function can(roles: readonly StaffRole[], action: Action): boolean {
  const allowed: readonly StaffRole[] = permissions[action]
  return roles.some((role) => allowed.includes(role))
}
