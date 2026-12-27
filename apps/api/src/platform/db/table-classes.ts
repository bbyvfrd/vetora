import { getTableName } from 'drizzle-orm'
import {
  administration,
  appointment,
  appointmentType,
  arrival,
  auditEvent,
  breed,
  careRelationship,
  cashDayClose,
  client,
  clientContact,
  clinicalObservation,
  controlledDrugEntry,
  dispenseEvent,
  doseCalculation,
  dueItem,
  encounter,
  encounterAmendment,
  encounterDiagnosis,
  file,
  fiscalReceipt,
  goodsReceipt,
  goodsReceiptLine,
  importBatch,
  invoice,
  invoiceLine,
  invoiceNumberSeq,
  issuedDocument,
  ledgerEntry,
  location,
  lot,
  ownership,
  patient,
  patientAlert,
  patientProblem,
  payment,
  paymentAllocation,
  practiceSettings,
  prescription,
  prescriptionLine,
  preventiveProtocol,
  preventiveRecord,
  product,
  productSpeciesDose,
  resource,
  resourceBooking,
  service,
  species,
  staffMember,
  stockCount,
  stockCountLine,
  stockLocation,
  stockMovement,
  stockTransfer,
} from './practice-schema.js'

/**
 * The table class registry (spec 0002, "Conventions": Table classes; "Security model": Grants pass): what the practice
 * role may do in its schema, as data. Every practice table names its class here, a view is listed to be read, a
 * function to be called, and the grants pass (grants.ts) turns the entries into GRANT and REVOKE statements after each
 * practice migration, inside the schema's transaction, refusing the schema when it and this file disagree. So a table
 * never ships with wider rights than its class, and a module's schema.ts and its entries here change in one commit.
 * control.practice is not here: the control set carries its own grants.
 */

/** A practice table's entry: its class, and the column exceptions the class allows. */
export type TableEntry =
  /** INSERT and SELECT: a record is never changed, a correction is a new row (CR-1, RX-4, BL-6). */
  | { class: 'append_only' }
  /**
   * INSERT and SELECT, and UPDATE on the named columns alone (`consent_record.withdrawn_at`); the set_once() trigger
   * lets each go from null to a value once. `movesLater` names an instant that may only move later
   * (`care_relationship.lapses_at`), which the trigger takes as a `later:<column>` argument; `free` names a column that
   * may change while the row lives (`invoice_line.quantity` while its invoice is a draft, lock_parent() freezing it
   * after), which the trigger takes as `free:<column>`.
   */
  | {
      class: 'set_once'
      setOnce: readonly [string, ...string[]]
      movesLater?: readonly string[]
      free?: readonly string[]
    }
  /** INSERT, SELECT, UPDATE, never DELETE: a record retires by status (IN-6). `noWrite` names columns the role neither inserts nor updates (`lot.quantity_on_hand`, the movement trigger's alone). */
  | { class: 'mutable'; noWrite?: readonly string[] }
  /** As mutable until the status column reaches its final value; the freeze_record() trigger then refuses every change but the columns it names (and lock_parent() its child rows). */
  | { class: 'frozen_by_status'; noWrite?: readonly string[] }
  /** SELECT only: the rows come from an owner run function (`audit_row()`, `register_controlled_movement()`). */
  | { class: 'function_written' }

export type TableClass = TableEntry['class']

export type TableClassRegistry = {
  /** Every table of the practice schema but Drizzle's migrations table, by name. */
  tables: ReadonlyMap<string, TableEntry>
  /** The views the practice role reads (SELECT): `client_balance` arrives with slice 1. */
  views: ReadonlySet<string>
  /**
   * The functions the practice role calls (EXECUTE on every overload of the name): `next_invoice_number` with slice 1,
   * `revert_import` with feature 16, the one way a row is deleted (ADR 0021).
   * Trigger functions are not here: a trigger runs its function without EXECUTE.
   */
  functions: ReadonlySet<string>
}

export const tableClassRegistry: TableClassRegistry = {
  tables: new Map<string, TableEntry>([
    [getTableName(practiceSettings), { class: 'mutable' }],
    [getTableName(location), { class: 'mutable' }],
    [getTableName(staffMember), { class: 'mutable' }],
    /** Written only by audit_row(); the practice role reads it (AC-8, AC-9). */
    [getTableName(auditEvent), { class: 'function_written' }],
    // The Client module (#21).
    [getTableName(client), { class: 'mutable' }],
    [getTableName(clientContact), { class: 'mutable' }],
    // The Patient module (#21): species seeded by the species_seed migration, the clinic adding breeds; an ownership
    // period is closed by filling valid_to once (AC-5).
    [getTableName(species), { class: 'mutable' }],
    [getTableName(breed), { class: 'mutable' }],
    [getTableName(patient), { class: 'mutable' }],
    [getTableName(ownership), { class: 'set_once', setOnce: ['valid_to'] }],
    // An alert is cleared once, by somebody; a changed one is another row (#84).
    [getTableName(patientProblem), { class: 'mutable' }],
    [getTableName(patientAlert), { class: 'set_once', setOnce: ['cleared_at', 'cleared_by'] }],
    // The Clinical Record module (#22): a care relationship ends once and lapses later with each finalised visit
    // (CR-4); a visit freezes when it is finalised or discarded (CR-1, AC-2).
    [
      getTableName(careRelationship),
      { class: 'set_once', setOnce: ['ended_at', 'ended_by'], movesLater: ['lapses_at'] },
    ],
    [getTableName(encounter), { class: 'frozen_by_status' }],
    // A reading is never changed: a corrected weight is a new row (PT-2, AC-6; #23).
    [getTableName(clinicalObservation), { class: 'append_only' }],
    // A diagnosis is taken off a draft visit; a completed one is amended and never changed (CR-1; #86).
    [getTableName(encounterDiagnosis), { class: 'set_once', setOnce: ['removed_at'] }],
    [getTableName(encounterAmendment), { class: 'append_only' }],
    // A file is taken off once, and otherwise never changed (#87, ADR 0016).
    [getTableName(file), { class: 'set_once', setOnce: ['removed_at', 'removed_by'] }],
    // What was printed for a client stays as it was (#96, ADR 0018).
    [getTableName(issuedDocument), { class: 'append_only' }],
    // An import is written once; only revert_import() says it was taken back (#109, ADR 0021).
    [getTableName(importBatch), { class: 'append_only' }],
    // The Preventive Care module (#91, ADR 0017): a record is taken off once and never changed.
    [getTableName(preventiveProtocol), { class: 'mutable' }],
    [getTableName(preventiveRecord), { class: 'set_once', setOnce: ['removed_at', 'removed_by'] }],
    [getTableName(dueItem), { class: 'mutable' }],
    // The Inventory module (#25): the price list, edited and retired by `active`.
    [getTableName(service), { class: 'mutable' }],
    // Products and stock (#42): a delivery's lines and every movement are never changed, a correction being another
    // movement; a lot's balance is written by apply_stock_movement() alone.
    [getTableName(product), { class: 'mutable' }],
    [getTableName(productSpeciesDose), { class: 'mutable' }],
    [getTableName(stockLocation), { class: 'mutable' }],
    [getTableName(lot), { class: 'mutable', noWrite: ['quantity_on_hand'] }],
    [getTableName(goodsReceipt), { class: 'mutable' }],
    [getTableName(goodsReceiptLine), { class: 'append_only' }],
    [getTableName(stockMovement), { class: 'append_only' }],
    // Moving and counting stock (ADR 0013): a count freezes when it is closed, and its lines with it (lock_parent()).
    [getTableName(stockTransfer), { class: 'append_only' }],
    [getTableName(stockCount), { class: 'frozen_by_status' }],
    [getTableName(stockCountLine), { class: 'mutable' }],
    // The controlled drug register, written by the movement's trigger alone (RX-4; #55, ADR 0011).
    [getTableName(controlledDrugEntry), { class: 'function_written' }],
    // The Billing module (#25): the counter only next_invoice_number() advances; an invoice freezes at issue and its
    // lines with it, a draft line's quantity changing and its removal set once; the ledger is never changed (BL-6).
    [getTableName(invoiceNumberSeq), { class: 'function_written' }],
    [getTableName(invoice), { class: 'frozen_by_status' }],
    [
      getTableName(invoiceLine),
      {
        class: 'set_once',
        setOnce: ['removed_at'],
        free: [
          'quantity',
          'discount_percent',
          'discount_given_minor',
          'discount_minor',
          'discount_reason',
          'total_minor',
          'sort',
        ],
      },
    ],
    [getTableName(ledgerEntry), { class: 'append_only' }],
    // A payment and what it paid are never changed: a refund or a reversal is a new row (BL-6, AC-9; #26).
    [getTableName(payment), { class: 'append_only' }],
    [getTableName(paymentAllocation), { class: 'append_only' }],
    // Nor is a fiscal receipt's number: a corrected one is a new row that replaces it (BL-4, ADR 0012; #62).
    [getTableName(fiscalReceipt), { class: 'append_only' }],
    /** A closed day is never opened again (#64). */
    [getTableName(cashDayClose), { class: 'append_only' }],
    // The Prescription & Dispensing module (#43): a prescription freezes at issue, except to cancel it, and its lines
    // with it; a draft line's directions change and its removal is set once (ADR 0010).
    [getTableName(prescription), { class: 'frozen_by_status' }],
    [
      getTableName(prescriptionLine),
      {
        class: 'set_once',
        setOnce: ['removed_at'],
        free: [
          'dose_amount',
          'route',
          'frequency',
          'duration_days',
          'quantity',
          'instructions',
          'dispense_at_clinic',
          'sort',
        ],
      },
    ],
    // Each calculation is a new row, the newest in force (RX-5, AC-6; #44).
    [getTableName(doseCalculation), { class: 'append_only' }],
    // What was handed over is never changed: a mistake is a return and a new dispense (AC-3; #45).
    [getTableName(dispenseEvent), { class: 'append_only' }],
    // Nor is what was given (HS-3, RX-3; #46).
    [getTableName(administration), { class: 'append_only' }],
    // The Scheduling module (#80, #81): a status says where an appointment, a claim or an arrival stands, and
    // check_move() which one may follow it (ADR 0015).
    [getTableName(resource), { class: 'mutable' }],
    [getTableName(appointmentType), { class: 'mutable' }],
    [getTableName(appointment), { class: 'mutable' }],
    [getTableName(resourceBooking), { class: 'mutable' }],
    [getTableName(arrival), { class: 'mutable' }],
  ]),
  /** A client's balance, the sum of their ledger rows (BL-6; #25). */
  views: new Set(['client_balance']),
  /** The gapless invoice number, taken by the issue handler (#25). */
  functions: new Set(['next_invoice_number', 'revert_import']),
}

/** The table privileges a class can grant; DELETE, TRUNCATE, REFERENCES, and TRIGGER are in none (IN-6). */
export type TablePrivilege = 'INSERT' | 'SELECT' | 'UPDATE'

export type TableGrant = {
  /** The table level privileges. */
  privileges: readonly TablePrivilege[]
  /** The columns a column level INSERT covers, when the entry narrows it: every column but the noWrite ones. */
  insertColumns?: readonly string[]
  /** The columns a column level UPDATE covers, when the class narrows it: the set once columns, or every column but the noWrite ones. */
  updateColumns?: readonly string[]
  /** The columns the entry names, which the table must have. */
  namedColumns: readonly string[]
}

/** What an entry grants the practice role on its table (spec 0002, "Conventions": Table classes), given the table's columns. */
export function grantOf(entry: TableEntry, columns: readonly string[]): TableGrant {
  switch (entry.class) {
    case 'append_only':
      return { privileges: ['INSERT', 'SELECT'], namedColumns: [] }
    case 'set_once': {
      const updatable = [...entry.setOnce, ...(entry.movesLater ?? []), ...(entry.free ?? [])]
      return { privileges: ['INSERT', 'SELECT'], updateColumns: updatable, namedColumns: updatable }
    }
    case 'mutable':
    case 'frozen_by_status': {
      const noWrite = entry.noWrite ?? []
      if (noWrite.length === 0) return { privileges: ['INSERT', 'SELECT', 'UPDATE'], namedColumns: [] }
      const written = columns.filter((column) => !noWrite.includes(column))
      return { privileges: ['SELECT'], insertColumns: written, updateColumns: written, namedColumns: noWrite }
    }
    case 'function_written':
      return { privileges: ['SELECT'], namedColumns: [] }
  }
}

/**
 * The audit log: the one table without the two shared triggers, since the log is not itself audited and carries no
 * standard columns; every other table has both, or the grants pass refuses the schema (IN-1, AC-8; spec 0002,
 * "Security model": Audit is mandatory).
 */
export const AUDIT_LOG_TABLE = getTableName(auditEvent)

/** Drizzle's migrations table, one per schema: the one table of a practice schema outside the registry, read by migrate and granted to no practice role. */
export const MIGRATIONS_TABLE = '__drizzle_migrations'
