import { z } from 'zod'
import { PracticePath } from './practice.js'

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
 * reads the same table to hide what would be refused; the database still holds CR-2 by trigger. The manager role counts
 * only in a session signed in to with a code (ADR 0019), so what is the manager's alone here needs one.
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
  /** Add staff, change their roles, close and open their logins (spec #100). */
  keepStaff: ['manager'],
  /** The clinic's details and logo as printed, its branches, when a computer locks (spec #100). */
  keepClinicDetails: ['manager'],
  /** The price list and the products with their doses (spec #100). */
  keepPriceList: ['manager'],
  /** Read the clinic's daily figures, every branch at once (spec #113). */
  readDashboard: ['manager'],
  /** Bring in the clinic's own lists of clients and debts, and take them back (spec #108). */
  importRecords: ['manager'],
} as const satisfies Record<string, readonly StaffRole[]>

export type Action = keyof typeof permissions

/** Whether a member holding these roles may perform the action: any one role that may is enough. */
export function can(roles: readonly StaffRole[], action: Action): boolean {
  const allowed: readonly StaffRole[] = permissions[action]
  return roles.some((role) => allowed.includes(role))
}

/**
 * A handle (Username on screen): a lower case letter or digit, then up to 29 letters, digits, dots and underscores. With
 * the practice code it is what a person signs in with, and it never changes.
 */
export const HANDLE = /^[a-z0-9][a-z0-9._]{0,29}$/

const DisplayName = z.string().trim().min(1).max(100)
/** One role or several, kept in the order of STAFF_ROLES. */
const Roles = z.array(StaffRole).min(1).transform(orderRoles)

/** The path of a staff member: a new one's id is a UUID v7 the client generates, and becomes their login's. */
export const StaffPath = PracticePath.extend({ staffId: z.uuid() })
export type StaffPath = z.infer<typeof StaffPath>

/** PUT /api/p/{practiceId}/staff/{staffId} request: a new colleague and their login (spec #100). */
export const NewStaffMember = z.object({
  handle: z.string().trim().toLowerCase().regex(HANDLE),
  displayName: DisplayName,
  roles: Roles,
})
export type NewStaffMember = z.infer<typeof NewStaffMember>

/** PUT /api/p/{practiceId}/staff/{staffId}/details request. */
export const StaffChange = z.object({ displayName: DisplayName, roles: Roles })
export type StaffChange = z.infer<typeof StaffChange>

/**
 * What a first or a new password answers: it is shown once, to the manager who made it, and replaced by its person the
 * first time they sign in (ADR 0020).
 */
export const TemporaryPassword = z.object({ password: z.string() })
export type TemporaryPassword = z.infer<typeof TemporaryPassword>

/** What a manager may do to a login beside changing its name and roles. */
export const LOGIN_ACTS = ['close', 'open', 'unlock', 'removeApp'] as const
/** POST /api/p/{practiceId}/staff/{staffId}/login request. */
export const LoginAct = z.object({ act: z.enum(LOGIN_ACTS) })
export type LoginAct = z.infer<typeof LoginAct>

/** A staff member as the manager keeps them. */
export const StaffMember = z.object({
  id: z.uuid(),
  handle: z.string(),
  displayName: z.string(),
  roles: z.array(StaffRole),
  /** False once their login is closed: they sign in nowhere, and stay on what they wrote. */
  active: z.boolean(),
  /** Five wrong passwords in 15 minutes: until then, if nobody unlocks it. */
  lockedUntil: z.iso.datetime().nullable(),
  /** They have not chosen their own password yet. */
  temporaryPassword: z.boolean(),
  /** They sign in with a code of their authenticator app. */
  twoFactor: z.boolean(),
  hasPin: z.boolean(),
  version: z.int().positive(),
})
export type StaffMember = z.infer<typeof StaffMember>

/** GET /api/p/{practiceId}/staff response: everybody with a login, closed ones too. */
export const Staff = z.object({ staff: z.array(StaffMember) })
export type Staff = z.infer<typeof Staff>
