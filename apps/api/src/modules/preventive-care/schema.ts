import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { DUE_STATUSES, OPEN_DUE_STATUSES, PREVENTIVE_KINDS, sqlList } from '../../platform/db/domains.js'
import { staffMember, standardColumns } from '../../platform/db/platform-tables.js'

/**
 * The Preventive Care tables (spec 0002, "Data model sketch": Preventive Care; ADR 0017; #91): how long until the next
 * one, what an animal was given under it, and what is due. The keys to the other modules' tables and the protocols
 * every clinic starts with are written by hand in the migration.
 */

/**
 * How long until the next one, for a species (PT-3): `interval_days`, or `young_interval_days` while the animal is
 * younger than `young_until_weeks`. A proposal: the date the vet settles on is the record's.
 */
export const preventiveProtocol = pgTable(
  'preventive_protocol',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    speciesId: uuid('species_id').notNull(),
    kind: text('kind', { enum: PREVENTIVE_KINDS }).notNull(),
    nameAz: text('name_az'),
    nameRu: text('name_ru'),
    nameEn: text('name_en'),
    intervalDays: integer('interval_days').notNull(),
    youngUntilWeeks: integer('young_until_weeks'),
    youngIntervalDays: integer('young_interval_days'),
    active: boolean('active').notNull().default(true),
    ...standardColumns(),
  },
  (table) => [
    check('preventive_protocol_kind_check', sql`${table.kind} in (${sqlList(PREVENTIVE_KINDS)})`),
    check(
      'preventive_protocol_name_check',
      sql`coalesce(${table.nameAz}, ${table.nameRu}, ${table.nameEn}) is not null`,
    ),
    check('preventive_protocol_interval_check', sql`${table.intervalDays} > 0`),
    check(
      'preventive_protocol_young_check',
      sql`(${table.youngUntilWeeks} is null) = (${table.youngIntervalDays} is null) and ${table.youngUntilWeeks} > 0 and ${table.youngIntervalDays} > 0`,
    ),
    index('preventive_protocol_species_idx').on(table.speciesId),
  ],
)

/**
 * A vaccine, a deworming or a parasite treatment the animal was given (ADR 0017), set once: one written by mistake is
 * taken off. Given here, it names what was given (`administration_id`), its visit and its product, which the
 * migration's keys hold to be the same patient's; given elsewhere it has none of them, and says what the passport says.
 */
export const preventiveRecord = pgTable(
  'preventive_record',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    patientId: uuid('patient_id').notNull(),
    protocolId: uuid('protocol_id')
      .notNull()
      .references(() => preventiveProtocol.id),
    encounterId: uuid('encounter_id'),
    administrationId: uuid('administration_id'),
    productId: uuid('product_id'),
    /** What was given elsewhere, and its batch, as the passport has them. */
    productName: text('product_name'),
    batchNumber: text('batch_number'),
    /** The practice's day it was given, and when the next is due; null when nothing follows. */
    givenOn: date('given_on').notNull(),
    nextDueOn: date('next_due_on'),
    recordedBy: uuid('recorded_by')
      .notNull()
      .references(() => staffMember.id),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    removedBy: uuid('removed_by').references(() => staffMember.id),
    ...standardColumns(),
  },
  (table) => [
    check(
      'preventive_record_given_check',
      sql`num_nonnulls(${table.encounterId}, ${table.administrationId}, ${table.productId}) in (0, 3) and (${table.administrationId} is null or num_nonnulls(${table.productName}, ${table.batchNumber}) = 0)`,
    ),
    check('preventive_record_next_check', sql`${table.nextDueOn} > ${table.givenOn}`),
    check('preventive_record_removed_check', sql`(${table.removedAt} is null) = (${table.removedBy} is null)`),
    index('preventive_record_patient_idx').on(table.patientId, table.protocolId, table.givenOn),
    index('preventive_record_protocol_idx').on(table.protocolId),
    index('preventive_record_encounter_idx').on(table.encounterId),
    /** What was given is recorded once, and the protocol a product went under last. */
    uniqueIndex('preventive_record_administration_idx')
      .on(table.administrationId)
      .where(sql`${table.removedAt} is null`),
    index('preventive_record_product_idx').on(table.productId, table.createdAt),
    index('preventive_record_recorded_by_idx').on(table.recordedBy),
    index('preventive_record_removed_by_idx').on(table.removedBy),
    /** The target of due_item's key on its record, with the record's patient and protocol. */
    uniqueIndex('preventive_record_id_patient_protocol_idx').on(table.id, table.patientId, table.protocolId),
  ],
)

/**
 * Something an animal is due for (docs/domain.md §7.3; ADR 0017): the next one after a record, under its protocol, or a
 * recheck a visit asked for, which has neither. An animal has at most one open for a protocol, a visit at most one open
 * recheck. `booked` names the appointment, and is read through it.
 */
export const dueItem = pgTable(
  'due_item',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    patientId: uuid('patient_id').notNull(),
    protocolId: uuid('protocol_id').references(() => preventiveProtocol.id),
    recordId: uuid('record_id'),
    /** The visit that asked for a recheck. */
    sourceEncounterId: uuid('source_encounter_id'),
    /** What the recheck is for, in the words of whoever asked for it. */
    reason: text('reason'),
    dueOn: date('due_on').notNull(),
    status: text('status', { enum: DUE_STATUSES }).notNull().default('due'),
    appointmentId: uuid('appointment_id'),
    /** Who last said how it stands, and when; null while nobody has. */
    handledBy: uuid('handled_by').references(() => staffMember.id),
    handledAt: timestamp('handled_at', { withTimezone: true }),
    /** What they said of it. */
    note: text('note'),
    ...standardColumns(),
  },
  (table) => [
    check('due_item_status_check', sql`${table.status} in (${sqlList(DUE_STATUSES)})`),
    check(
      'due_item_source_check',
      sql`(${table.protocolId} is null) = (${table.recordId} is null) and (${table.protocolId} is null) = (${table.sourceEncounterId} is not null)`,
    ),
    check('due_item_reason_check', sql`${table.reason} is null or ${table.sourceEncounterId} is not null`),
    check('due_item_booked_check', sql`${table.status} <> 'booked' or ${table.appointmentId} is not null`),
    check('due_item_handled_check', sql`(${table.handledBy} is null) = (${table.handledAt} is null)`),
    foreignKey({
      name: 'due_item_record_patient_protocol_fkey',
      columns: [table.recordId, table.patientId, table.protocolId],
      foreignColumns: [preventiveRecord.id, preventiveRecord.patientId, preventiveRecord.protocolId],
    }),
    uniqueIndex('due_item_open_protocol_idx')
      .on(table.patientId, table.protocolId)
      .where(sql`${table.status} in (${sqlList(OPEN_DUE_STATUSES)})`),
    uniqueIndex('due_item_open_recheck_idx')
      .on(table.sourceEncounterId)
      .where(sql`${table.status} in (${sqlList(OPEN_DUE_STATUSES)})`),
    /** The due list, by day. */
    index('due_item_open_due_on_idx')
      .on(table.dueOn)
      .where(sql`${table.status} in (${sqlList(OPEN_DUE_STATUSES)})`),
    index('due_item_patient_idx').on(table.patientId),
    index('due_item_protocol_idx').on(table.protocolId),
    index('due_item_record_idx').on(table.recordId),
    index('due_item_source_encounter_idx').on(table.sourceEncounterId),
    index('due_item_appointment_idx').on(table.appointmentId),
    index('due_item_handled_by_idx').on(table.handledBy),
  ],
)
