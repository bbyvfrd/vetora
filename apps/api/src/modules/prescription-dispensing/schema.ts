import { sql } from 'drizzle-orm'
import {
  type AnyPgColumn,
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
import { FREQUENCIES, MEDICINE_ROUTES, STOCK_UNITS, SUBSTANCE_UNITS, sqlList } from '../../platform/db/domains.js'
import { location, staffMember, standardColumns } from '../../platform/db/platform-tables.js'

/**
 * The Prescription & Dispensing tables (spec 0002, "Data model sketch": Prescription, Dispensing, and Administration):
 * `prescription` and `prescription_line` (#43), `dose_calculation` (#44), `dispense_event` (#45), `administration`
 * (#46, ADR 0001), `controlled_drug_entry` with `record_controlled_entry()` (feature 7); `product_species_dose` is the
 * Inventory module's. What drizzle-kit does not model is written by hand in the migration: the keys to the Clinical
 * Record, Patient and Inventory modules' tables, the issue trigger (AC-14, RX-2), the freeze, the refused discard of a
 * visit, the weight a dose names (AC-6), and what a dispense and an administration need and cannot be without (AC-3).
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

/**
 * How a dose was worked out (docs/domain.md §7.3: DoseCalculation; RX-5), append only: the weight observation and its
 * value as it was, the dose per kg, the concentration, and the result before rounding, so a corrected weight or a
 * changed product leaves it alone (PT-2, AC-6). It is of exactly one of a prescription's line, whose newest row is the
 * one in force, and something given at a visit (#47, ADR 0010). `check_dose_weight()` requires a weight of the same
 * patient and its exact value, and for a line a prescription that is still a draft. `weight_observation_id` and
 * `species_id` are other modules' tables: plain uuids here, their keys in the migration.
 */
export const doseCalculation = pgTable(
  'dose_calculation',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    prescriptionLineId: uuid('prescription_line_id').references(() => prescriptionLine.id),
    administrationId: uuid('administration_id').references((): AnyPgColumn => administration.id),
    weightObservationId: uuid('weight_observation_id').notNull(),
    weightKg: numeric('weight_kg', { precision: 6, scale: 3, mode: 'number' }).notNull(),
    speciesId: uuid('species_id').notNull(),
    concentration: numeric('concentration', { mode: 'number' }).notNull(),
    concentrationUnit: text('concentration_unit', { enum: SUBSTANCE_UNITS }).notNull(),
    dosePerKg: numeric('dose_per_kg', { mode: 'number' }).notNull(),
    doseUnit: text('dose_unit', { enum: SUBSTANCE_UNITS }).notNull(),
    /** In the product's stock unit, not rounded. */
    resultAmount: numeric('result_amount', { mode: 'number' }).notNull(),
    resultUnit: text('result_unit', { enum: STOCK_UNITS }).notNull(),
    calculatedBy: uuid('calculated_by')
      .notNull()
      .references(() => staffMember.id),
    ...standardColumns(),
  },
  (table) => [
    /** What the dose is of: a line, or something given (ADR 0010). */
    check(
      'dose_calculation_one_of_check',
      sql`num_nonnulls(${table.prescriptionLineId}, ${table.administrationId}) = 1`,
    ),
    check(
      'dose_calculation_amounts_check',
      sql`${table.weightKg} > 0 and ${table.concentration} > 0 and ${table.dosePerKg} > 0 and ${table.resultAmount} > 0`,
    ),
    check(
      'dose_calculation_concentration_unit_check',
      sql`${table.concentrationUnit} in (${sqlList(SUBSTANCE_UNITS)})`,
    ),
    check('dose_calculation_dose_unit_check', sql`${table.doseUnit} in (${sqlList(SUBSTANCE_UNITS)})`),
    check('dose_calculation_result_unit_check', sql`${table.resultUnit} in (${sqlList(STOCK_UNITS)})`),
    index('dose_calculation_line_idx').on(table.prescriptionLineId, table.id),
    /** Given once, a dose was worked out once; a line's again whenever it is changed. */
    uniqueIndex('dose_calculation_administration_idx').on(table.administrationId),
    index('dose_calculation_weight_idx').on(table.weightObservationId),
    index('dose_calculation_species_idx').on(table.speciesId),
    index('dose_calculation_calculated_by_idx').on(table.calculatedBy),
  ],
)

/**
 * A medicine handed over (docs/domain.md §7.3: DispenseEvent, shown as Dispense; RX-1, RX-2, RX-3), append only and
 * location scoped (IN-5): how much of a prescription's line, from which lot, by whom. A line is dispensed in as many
 * parts as it takes. `check_dispense()` requires an issued prescription, a live line supplied by the clinic and a total
 * within its quantity, and `require_usable_lot()` an active, unexpired lot of the line's product at this location; the
 * deferred `assert_dispense()` refuses a commit without its one stock movement and its one invoice line. `lot_id` is
 * the Inventory module's table: a plain uuid here, its key in the migration. `instructions_printed` waits for labels
 * (feature 14).
 */
export const dispenseEvent = pgTable(
  'dispense_event',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id),
    prescriptionLineId: uuid('prescription_line_id')
      .notNull()
      .references(() => prescriptionLine.id),
    lotId: uuid('lot_id').notNull(),
    /** In the line's unit, which is the product's stock unit. */
    quantity: numeric('quantity', { mode: 'number' }).notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    dispensedBy: uuid('dispensed_by')
      .notNull()
      .references(() => staffMember.id),
    ...standardColumns(),
  },
  (table) => [
    check('dispense_event_quantity_check', sql`${table.quantity} > 0`),
    check('dispense_event_occurred_at_check', sql`${table.occurredAt} <= now()`),
    index('dispense_event_line_idx').on(table.prescriptionLineId),
    index('dispense_event_lot_idx').on(table.lotId),
    index('dispense_event_location_idx').on(table.locationId),
    index('dispense_event_dispensed_by_idx').on(table.dispensedBy),
  ],
)

/** How an administration ended (docs/domain.md §7.3); the consult room records what was given, the ward all three (slice 8). */
export const ADMINISTRATION_STATUSES = ['given', 'refused', 'missed'] as const

/**
 * A medicine or a consumable given to a patient at a visit (docs/domain.md §7.3: Administration, shown as Given in the
 * room; ADR 0001; RX-1, RX-3), append only and location scoped (IN-5): what, from which lot, by whom and when. The
 * dose is what the patient received and the quantity what left the lot, both in the product's stock unit: part of an
 * ampoule given takes the whole one (ADR 0010). A drug has a dose and a route, a consumable neither.
 * `require_usable_lot()` requires an active, unexpired lot of the product at this location, `lock_parent()` a visit
 * that is not cancelled, and the deferred `assert_administration()` refuses a commit without its one stock movement
 * and its one invoice line. `encounter_id`, `product_id` and `lot_id` are other modules' tables: plain uuids here,
 * their keys in the migration. `treatment_due_id`, which makes the visit optional, and `service_id` wait for the ward
 * (slice 8).
 */
export const administration = pgTable(
  'administration',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id),
    encounterId: uuid('encounter_id').notNull(),
    productId: uuid('product_id').notNull(),
    lotId: uuid('lot_id'),
    doseAmount: numeric('dose_amount', { mode: 'number' }),
    quantity: numeric('quantity', { mode: 'number' }),
    route: text('route', { enum: MEDICINE_ROUTES }),
    status: text('status', { enum: ADMINISTRATION_STATUSES }).notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    performedBy: uuid('performed_by')
      .notNull()
      .references(() => staffMember.id),
    note: text('note'),
    ...standardColumns(),
  },
  (table) => [
    check('administration_status_check', sql`${table.status} in (${sqlList(ADMINISTRATION_STATUSES)})`),
    /** What was given came out of a lot; what was not took nothing. */
    check(
      'administration_given_check',
      sql`(${table.status} = 'given') = (${table.lotId} is not null) and (${table.status} = 'given') = (${table.quantity} is not null)`,
    ),
    check('administration_quantity_check', sql`${table.quantity} > 0`),
    check('administration_dose_check', sql`${table.doseAmount} > 0`),
    check('administration_route_check', sql`${table.route} in (${sqlList(MEDICINE_ROUTES)})`),
    check('administration_occurred_at_check', sql`${table.occurredAt} <= now()`),
    index('administration_encounter_idx').on(table.encounterId),
    /** The target of preventive_record's key on what was given, its visit and its product together. */
    uniqueIndex('administration_id_encounter_product_idx').on(table.id, table.encounterId, table.productId),
    index('administration_product_idx').on(table.productId),
    index('administration_lot_idx').on(table.lotId),
    index('administration_location_idx').on(table.locationId),
    index('administration_performed_by_idx').on(table.performedBy),
  ],
)
