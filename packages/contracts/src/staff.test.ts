import { describe, expect, it } from 'vitest'
import { type Action, can, joinRoles, parseRoles, STAFF_ROLES, type StaffRole } from './staff.js'

/**
 * Spec #18's matrix and the rows of specs #41, #79 and #90 ("Contracts"), written out per role from the specs' tables rather than from `permissions`, so a
 * changed row in the code disagrees with this one.
 */
const allowedBySpec: Record<StaffRole, Action[]> = {
  manager: [
    'registerClientsAndPatients',
    'keepAlerts',
    'attachFiles',
    'keepSchedule',
    'setUpSchedule',
    'invoiceAndTakePayment',
    'refundPayments',
    'closeDay',
    'readRecords',
    'readMedicines',
    'keepStock',
    'issueDocuments',
    'readRegister',
    'keepDueList',
    'keepProtocols',
  ],
  veterinarian: [
    'registerClientsAndPatients',
    'keepAlerts',
    'attachFiles',
    'keepProblems',
    'amendVisits',
    'keepSchedule',
    'recordWeight',
    'recordVitalSignsAndNote',
    'conductEncounter',
    'invoiceAndTakePayment',
    'readRecords',
    'prescribe',
    'dispense',
    'dispenseControlled',
    'give',
    'readMedicines',
    'keepStock',
    'issueDocuments',
    'readRegister',
    'keepDueList',
    'keepProtocols',
  ],
  assistant: [
    'registerClientsAndPatients',
    'keepAlerts',
    'attachFiles',
    'keepProblems',
    'keepSchedule',
    'recordWeight',
    'recordVitalSignsAndNote',
    'invoiceAndTakePayment',
    'readRecords',
    'dispense',
    'dispenseControlled',
    'give',
    'readMedicines',
    'keepStock',
    'issueDocuments',
    'keepDueList',
  ],
  receptionist: [
    'registerClientsAndPatients',
    'keepAlerts',
    'attachFiles',
    'keepSchedule',
    'recordWeight',
    'invoiceAndTakePayment',
    'refundPayments',
    'closeDay',
    'readRecords',
    'dispense',
    'readMedicines',
    'issueDocuments',
    'keepDueList',
  ],
  groomer: [],
}

const actions: Action[] = [
  'registerClientsAndPatients',
  'keepAlerts',
  'attachFiles',
  'keepProblems',
  'amendVisits',
  'keepSchedule',
  'setUpSchedule',
  'recordWeight',
  'recordVitalSignsAndNote',
  'conductEncounter',
  'invoiceAndTakePayment',
  'refundPayments',
  'closeDay',
  'readRecords',
  'prescribe',
  'dispense',
  'dispenseControlled',
  'give',
  'readMedicines',
  'keepStock',
  'issueDocuments',
  'readRegister',
  'keepDueList',
  'keepProtocols',
]

describe('the permission matrix (spec #18 story 74, spec #41 story 39)', () => {
  it('holds exactly the five staff roles', () => {
    expect([...STAFF_ROLES].sort()).toEqual(['assistant', 'groomer', 'manager', 'receptionist', 'veterinarian'])
  })

  it.each(STAFF_ROLES)('lets a %s perform the actions of its row in the spec and no other', (role) => {
    expect(actions.filter((action) => can([role], action))).toEqual(allowedBySpec[role])
  })

  it('lets only a veterinarian conduct an Encounter (CR-2), and a groomer read nothing (story 72)', () => {
    expect(STAFF_ROLES.filter((role) => can([role], 'conductEncounter'))).toEqual(['veterinarian'])
    expect(actions.some((action) => can(['groomer'], action))).toBe(false)
  })

  it('gives several roles the union of their rows, and no roles nothing', () => {
    expect(can(['groomer', 'receptionist'], 'recordWeight')).toBe(true)
    expect(can(['manager', 'receptionist'], 'conductEncounter')).toBe(false)
    expect(actions.some((action) => can([], action))).toBe(false)
  })
})

describe('the comma joined roles of a membership (control.member.role, spec #18)', () => {
  it('joins roles once each in the order of the five, and reads them back', () => {
    expect(joinRoles(['receptionist', 'assistant', 'receptionist'])).toBe('assistant,receptionist')
    expect(parseRoles('assistant,receptionist')).toEqual(['assistant', 'receptionist'])
    expect(parseRoles(joinRoles(['groomer', 'manager']))).toEqual(['manager', 'groomer'])
  })

  it('drops what is not one of the five when reading', () => {
    expect(parseRoles('member,veterinarian,')).toEqual(['veterinarian'])
    expect(parseRoles('')).toEqual([])
  })
})
