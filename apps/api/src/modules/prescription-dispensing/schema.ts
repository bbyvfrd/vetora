import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { FREQUENCIES, MEDICINE_ROUTES, STOCK_UNITS, sqlList } from '../../platform/db/domains.js'
import { staffMember, standardColumns } from '../../platform/db/platform-tables.js'

/**
 * The Prescription & Dispensing tables (spec 0002, "Data model sketch": Prescription, Dispensing, and Administration):
 * `prescription` and `prescription_line` (#43), `dose_calculation` (#44), `dispense_event` (#45), `administration`
 * (#46, ADR 0001), `controlled_drug_entry` with `record_controlled_entry()` (feature 7); `product_species_dose` is the
 * Inventory module's. What drizzle-kit does not model is written by hand in the migration: the keys to the Clinical
 * Record and Inventory modules' tables, the issue trigger (AC-14, RX-2), the freeze, and the refused discard of a visit.
 */

/** draft while its lines are written; issued by a veterinarian (frozen); cancelled is final. */
export const PRESCRIPTION_STATUSES = ['draft', 'issued', 'cancelled'] as const

/**
 * A prescription (docs/domain.md §7.3), frozen by status: once issued only the move to cancelled is left, with a
 * reason, and a cancelled one never changes. `issue_prescription()` requires the acting veterinarian as its
 * prescriber, a care relationship current at that moment (CR-4, AC-14) and at least one live line. `encounter_id` and
 * `patient_id` are keyed together to the visit's own pair, so a prescription is always for the visit's patient. A
 * visit has at most one draft at a time and any number of issued ones. A draft cancelled with its visit carries no
 * reason. `encounter_id`, `patient_id` and `care_relationship_id` are other modules' tables: plain uuids here, their
 * keys in the migration.
 */
export const prescription = pgTable(
  'prescription',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    encounterId: uuid('encounter_id').notNull(),
    patientId: uuid('patient_id').notNull(),
    /** Who started the draft; from the issue on, who issued it. */
    prescriberId: uuid('prescriber_id')
      .notNull()
      .references(() => staffMember.id),
    /** Set at issue: the relationship the issue trigger checks. */
    careRelationshipId: uuid('care_relationship_id'),
    status: text('status', { enum: PRESCRIPTION_STATUSES }).notNull().default('draft'),
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    notes: text('notes'),
    ...standardColumns(),
  },
  (table) => [
    check('prescription_status_check', sql`${table.status} in (${sqlList(PRESCRIPTION_STATUSES)})`),
    /** An issued one names when and under which relationship; a draft neither; a cancelled one as it was before. */
    check(
      'prescription_issued_check',
      sql`(${table.issuedAt} is null) = (${table.careRelationshipId} is null) and case ${table.status} when 'draft' then ${table.issuedAt} is null when 'issued' then ${table.issuedAt} is not null else true end`,
    ),
    check('prescription_cancelled_check', sql`(${table.status} = 'cancelled') = (${table.cancelledAt} is not null)`),
    /** Withdrawing what was issued says why, and nothing else carries a reason. */
    check(
      'prescription_cancel_reason_check',
      sql`(${table.status} = 'cancelled' and ${table.issuedAt} is not null) = (coalesce(${table.cancelReason}, '') ~ '\\S')`,
    ),
    uniqueIndex('prescription_encounter_draft_idx').on(table.encounterId).where(sql`${table.status} = 'draft'`),
    index('prescription_encounter_idx').on(table.encounterId),
    index('prescription_patient_idx').on(table.patientId),
    index('prescription_prescriber_idx').on(table.prescriberId),
    index('prescription_care_relationship_idx').on(table.careRelationshipId),
  ],
)

/**
 * A medication of a prescription (docs/domain.md §7.3: PrescriptionLine), frozen with it (lock_parent()). Its product
 * and the unit it is counted in are fixed at insert; the directions, the quantity and who supplies it change while the
 * prescription is a draft, and `removed_at` is set once (ADR 0010). `instructions` is the vet's free note alone ("with
 * food"): the directions sentence is composed from the fields. `product_id` is the Inventory module's table.
 */
export const prescriptionLine = pgTable(
  'prescription_line',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    prescriptionId: uuid('prescription_id')
      .notNull()
      .references(() => prescription.id),
    productId: uuid('product_id').notNull(),
    /** One dose, in `dose_unit`. */
    doseAmount: numeric('dose_amount', { mode: 'number' }),
    /** The product's stock unit when the line was written, which the quantity is in too. */
    doseUnit: text('dose_unit', { enum: STOCK_UNITS }).notNull(),
    route: text('route', { enum: MEDICINE_ROUTES }),
    frequency: text('frequency', { enum: FREQUENCIES }),
    durationDays: integer('duration_days'),
    quantity: numeric('quantity', { mode: 'number' }).notNull(),
    instructions: text('instructions'),
    /** Supplied by the clinic, or to buy at a pharmacy. */
    dispenseAtClinic: boolean('dispense_at_clinic').notNull(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    sort: integer('sort').notNull(),
    ...standardColumns(),
  },
  (table) => [
    check('prescription_line_dose_check', sql`${table.doseAmount} is null or ${table.doseAmount} > 0`),
    check('prescription_line_dose_unit_check', sql`${table.doseUnit} in (${sqlList(STOCK_UNITS)})`),
    check(
      'prescription_line_route_check',
      sql`${table.route} is null or ${table.route} in (${sqlList(MEDICINE_ROUTES)})`,
    ),
    check(
      'prescription_line_frequency_check',
      sql`${table.frequency} is null or ${table.frequency} in (${sqlList(FREQUENCIES)})`,
    ),
    check('prescription_line_duration_check', sql`${table.durationDays} is null or ${table.durationDays} > 0`),
    check('prescription_line_quantity_check', sql`${table.quantity} > 0`),
    index('prescription_line_prescription_idx').on(table.prescriptionId),
    index('prescription_line_product_idx').on(table.productId),
  ],
)
