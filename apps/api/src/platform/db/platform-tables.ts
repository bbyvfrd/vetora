import {
  STAFF_ROLES as CONTRACT_STAFF_ROLES,
  joinRoles as contractJoinRoles,
  orderRoles as contractOrderRoles,
  parseRoles as contractParseRoles,
} from '@vetora/contracts'
import { type SQL, sql } from 'drizzle-orm'
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import {
  currencyCode,
  DOCUMENT_KINDS,
  FILE_KINDS,
  FILE_TYPES,
  IMPORT_KINDS,
  langCode,
  minorUnits,
  sqlList,
} from './domains.js'

/**
 * The platform tables of a practice schema (spec 0002, "Data model sketch": Platform and settings): declared without a
 * schema, because the practice set is applied to every p_<id> schema with search_path set to it (spec 0002,
 * "Interface surface"). Their classes are registered in table-classes.ts. Every table but audit_event spreads the
 * standard columns and carries the two shared triggers, set_updated_at and audit_row, attached in the migration
 * (drizzle-kit models tables, not triggers). Every export is tagged `@public`: a module's schema.ts builds on these
 * (standardColumns(), a reference to staff_member or location), and Biome's noPrivateImports lets a module import
 * nothing from src/platform/ without the tag (biome.jsonc, package visibility inside src/modules/).
 */

/**
 * The standard columns of every practice table (spec 0002, "Conventions": Standard columns): the clock and the actor
 * at creation and at the last update, and the version an update bumps by one (optimistic concurrency, 412 per spec
 * 0001). The set_updated_at trigger fills all five from the database clock and app.actor_id, never from the row the
 * client sent (IN-1); the actor columns are nullable because a migration writes as vetora_migrator with no actor.
 * The two staff_member references are not indexed, a deliberate exception to spec 0002's "foreign keys are indexed"
 * (Keys): staff_member.id is never deleted or retyped (IN-6), who wrote what is read from audit_event's actor index,
 * and an index on updated_by would defeat HOT updates on every row a different person touches.
 * @public
 */
export const standardColumns = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid('created_by').references((): AnyPgColumn => staffMember.id),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid('updated_by').references((): AnyPgColumn => staffMember.id),
  version: integer('version').notNull().default(1),
})

/**
 * The one settings row's constant id (the nil UUID): the check below keeps the table to exactly one row.
 * @public
 */
export const PRACTICE_SETTINGS_ID = '00000000-0000-0000-0000-000000000000'

/**
 * The practice's settings, exactly one row (spec 0002, "Platform and settings"), seeded by provisioning from its
 * arguments.
 * @public
 */
export const practiceSettings = pgTable(
  'practice_settings',
  {
    id: uuid('id').primaryKey().default(PRACTICE_SETTINGS_ID),
    legalName: text('legal_name').notNull(),
    displayName: text('display_name').notNull(),
    address: text('address'),
    phone: text('phone'),
    taxId: text('tax_id'),
    /** Instants are stored in UTC and shown in this zone (docs/domain.md §10). */
    timeZone: text('time_zone').notNull().default('Asia/Baku'),
    /** IN-4: the practice's currency, AZN for now. The two sql defaults: drizzle-kit leaves a custom type's default unquoted. */
    currency: currencyCode('currency').notNull().default(sql`'AZN'`),
    languages: langCode('languages').array().notNull().default(sql`'{az,ru}'`),
    defaultLanguage: langCode('default_language').notNull(),
    careRelationshipLapseMonths: integer('care_relationship_lapse_months').notNull().default(12),
    /** AC-13: the window assert_backdate_limit() measures occurred_at against; the check below keeps it a number of hours. */
    backdateLimitHours: integer('backdate_limit_hours').notNull().default(24),
    /** A shared computer locks after so many minutes with nobody at it (ADR 0019). */
    lockAfterMinutes: integer('lock_after_minutes').notNull().default(10),
    /** The logo on documents, by the hash of its bytes in the storage, and what kind of image it is (ADR 0020). */
    logoHash: text('logo_hash'),
    delegationEnabled: boolean('delegation_enabled').notNull().default(true),
    /** Set once: the set_once('only', 'go_live_at') trigger of the rules migration lets it go from null to a value once. */
    goLiveAt: timestamp('go_live_at', { withTimezone: true }),
    ...standardColumns(),
  },
  (table) => [
    check('practice_settings_single_row', sql`${table.id} = ${sql.raw(`'${PRACTICE_SETTINGS_ID}'`)}`),
    check('practice_settings_lock_after_minutes_check', sql`${table.lockAfterMinutes} between 1 and 120`),
    check('practice_settings_logo_check', sql`${table.logoHash} ~ '^[0-9a-f]{64}$'`),
    check('practice_settings_backdate_limit_hours_check', sql`${table.backdateLimitHours} >= 0`),
  ],
)

/**
 * Today's date where the practice is, `YYYY-MM-DD`: the database clock in the practice's time zone (docs/domain.md
 * §10), for the calendar facts a request writes, such as the day an owner's period starts. Read inside a practice
 * transaction.
 * @public
 */
export const practiceToday = () => practiceDayOf(sql`now()`)

/**
 * The day an instant falls on where the practice is, `YYYY-MM-DD`: a payment's business date from its `occurred_at`
 * (spec 0002, "Value sourcing": Record a payment). Read inside a practice transaction.
 * @public
 */
export const practiceDayOf = (instant: SQL) =>
  sql<string>`(${instant} at time zone (select ${practiceSettings.timeZone} from ${practiceSettings}))::date`

/**
 * The Monday of the week an instant falls in where the practice is, `YYYY-MM-DD`. Read inside a practice transaction.
 * @public
 */
export const practiceWeekOf = (instant: SQL) => sql<string>`date_trunc('week', ${practiceDayOf(instant)})::date::text`

/**
 * IN-5: a practice has a location from day one; provisioning seeds the default one.
 * @public
 */
export const location = pgTable(
  'location',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    name: text('name').notNull(),
    address: text('address'),
    phone: text('phone'),
    isDefault: boolean('is_default').notNull().default(false),
    active: boolean('active').notNull().default(true),
    ...standardColumns(),
  },
  (table) => [
    /** One default per practice. */
    uniqueIndex('location_default_idx').on(table.isDefault).where(sql`${table.isDefault}`),
  ],
)

/**
 * The staff roles a member can hold (docs/domain.md §3), defined once in @vetora/contracts beside the permission
 * matrix; a label change moves the translations, never the stored value.
 * @public
 */
export const STAFF_ROLES = CONTRACT_STAFF_ROLES
/** @public */
export type StaffRole = (typeof STAFF_ROLES)[number]
/**
 * A membership's roles to and from their comma joined form (`control.member.role`), and the five in their order,
 * from @vetora/contracts for a module, which may import only tagged platform exports.
 * @public
 */
export const joinRoles = contractJoinRoles
/** @public */
export const parseRoles = contractParseRoles
/** @public */
export const orderRoles = contractOrderRoles

/**
 * The practice's staff, the actor every write names (IN-1): a mirror of the control membership, synced idempotently
 * (slice 1); the first manager's row is written by provisioning as that manager. Stays a platform table: nearly every
 * table references it and it mirrors control, so it is infrastructure, not a module's own table.
 * @public
 */
export const staffMember = pgTable(
  'staff_member',
  {
    /** Equals the control user id (the sign in id, slice 1): never generated here. */
    id: uuid('id').primaryKey(),
    displayName: text('display_name').notNull(),
    roles: text('roles', { enum: STAFF_ROLES }).array().notNull(),
    active: boolean('active').notNull().default(true),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull(),
    ...standardColumns(),
  },
  (table) => [
    /** At least one role, every one of them from the five. */
    check(
      'staff_member_roles_check',
      sql`cardinality(${table.roles}) > 0 and ${table.roles} <@ ${sql.raw(`'{${STAFF_ROLES.join(',')}}'::text[]`)}`,
    ),
  ],
)

/**
 * The record of a file whose bytes are in the object storage (spec 0002, "Documents and files"; ADR 0016; #87): never
 * changed, taken off once when it was attached by mistake. It names a patient, and may name a visit of that patient's,
 * by the key on both in the migration, which this file cannot declare: the two tables are the modules'.
 */
export const file = pgTable(
  'file',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    /** The practice's id and the file's: never its name, which may be a person's. */
    storageKey: text('storage_key').notNull().unique(),
    contentType: text('content_type', { enum: FILE_TYPES }).notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    originalName: text('original_name'),
    kind: text('kind', { enum: FILE_KINDS }).notNull(),
    patientId: uuid('patient_id').notNull(),
    encounterId: uuid('encounter_id'),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => staffMember.id),
    uploadedAt: timestamp('uploaded_at', { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    removedBy: uuid('removed_by').references(() => staffMember.id),
    ...standardColumns(),
  },
  (table) => [
    check('file_kind_check', sql`${table.kind} in (${sqlList(FILE_KINDS)})`),
    check('file_content_type_check', sql`${table.contentType} in (${sqlList(FILE_TYPES)})`),
    check('file_size_check', sql`${table.sizeBytes} > 0`),
    check('file_sha256_check', sql`${table.sha256} ~ '^[0-9a-f]{64}$'`),
    check('file_removed_check', sql`(${table.removedAt} is null) = (${table.removedBy} is null)`),
    index('file_patient_idx').on(table.patientId, table.uploadedAt),
    index('file_encounter_idx').on(table.encounterId),
    index('file_uploaded_by_idx').on(table.uploadedBy),
    index('file_removed_by_idx').on(table.removedBy),
  ],
)

/**
 * What the clinic printed for a client, as it was (spec 0002, "Documents and files", as ADR 0018 amends it): one row for
 * a PDF in the object storage. Append only: a document says what was so when it was issued, and a later one says what is
 * so since. The same contents, in the same language, from the same template, are issued once (`contents_hash`).
 * @public
 */
export const issuedDocument = pgTable(
  'issued_document',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    kind: text('kind', { enum: DOCUMENT_KINDS }).notNull(),
    language: langCode('language').notNull(),
    /** DOCUMENT_TEMPLATE_VERSION (packages/contracts) as it was printed. */
    templateVersion: integer('template_version').notNull(),
    /** Of what it is of and what it says, never the contents themselves. */
    contentsHash: text('contents_hash').notNull().unique(),
    /** The practice's id and the document's. */
    storageKey: text('storage_key').notNull().unique(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    /** Null for a sale's invoice. */
    patientId: uuid('patient_id'),
    /** Null for a sale to somebody nobody named, and an animal nobody owns. */
    clientId: uuid('client_id'),
    encounterId: uuid('encounter_id'),
    prescriptionId: uuid('prescription_id'),
    invoiceId: uuid('invoice_id'),
    issuedBy: uuid('issued_by')
      .notNull()
      .references(() => staffMember.id),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
    ...standardColumns(),
  },
  (table) => [
    check('issued_document_kind_check', sql`${table.kind} in (${sqlList(DOCUMENT_KINDS)})`),
    check('issued_document_size_check', sql`${table.sizeBytes} > 0`),
    check('issued_document_sha256_check', sql`${table.sha256} ~ '^[0-9a-f]{64}$'`),
    check('issued_document_contents_hash_check', sql`${table.contentsHash} ~ '^[0-9a-f]{64}$'`),
    /** Each kind is of something: a prescription, an invoice, a visit, an animal. */
    check(
      'issued_document_of_check',
      sql`(${table.kind} = 'prescription') = (${table.prescriptionId} is not null)
        and (${table.kind} = 'invoice') = (${table.invoiceId} is not null)
        and (${table.kind} <> 'discharge_summary' or ${table.encounterId} is not null)
        and (${table.kind} = 'invoice' or ${table.patientId} is not null)`,
    ),
    index('issued_document_patient_idx').on(table.patientId, table.issuedAt),
    index('issued_document_client_idx').on(table.clientId),
    index('issued_document_encounter_idx').on(table.encounterId),
    index('issued_document_prescription_idx').on(table.prescriptionId),
    index('issued_document_invoice_idx').on(table.invoiceId),
    index('issued_document_issued_by_idx').on(table.issuedBy),
  ],
)

const AUDIT_ACTIONS = ['insert', 'update', 'delete'] as const

/**
 * The audit log (IN-1, AC-8): one row per insert, update, and delete on a practice table, written only by the
 * audit_row trigger function, which runs as the owner (the function written class: SELECT only for the practice role).
 * `changed` holds the row an insert wrote, the new values of the columns an update changed, or the row a delete removed,
 * so it carries the personal data of the tables it mirrors and never reaches a log or Sentry (spec 0002, "Security
 * model": Personal data). Never deleted (IN-6).
 * @public
 */
export const auditEvent = pgTable(
  'audit_event',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    tableName: text('table_name').notNull(),
    rowId: uuid('row_id').notNull(),
    action: text('action', { enum: AUDIT_ACTIONS }).notNull(),
    /** The staff member from app.actor_id; null only for a migration, which runs as vetora_migrator with no actor. */
    actorId: uuid('actor_id').references(() => staffMember.id),
    /** `request`, or `migration:<name>` from app.migration on a vetora_migrator session. */
    source: text('source').notNull(),
    /** The database clock, never a client value. */
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    changed: jsonb('changed').notNull(),
    /** app.request_id when the request context set it (slice 1). */
    requestId: text('request_id'),
  },
  (table) => [
    check(
      'audit_event_action_check',
      sql`${table.action} in (${sql.raw(AUDIT_ACTIONS.map((action) => `'${action}'`).join(', '))})`,
    ),
    check('audit_event_source_check', sql`${table.source} = 'request' or ${table.source} like 'migration:%'`),
    /** No system actor (IN-1): a row without an actor is a migration's, and says so. */
    check('audit_event_actor_check', sql`${table.actorId} is not null or ${table.source} like 'migration:%'`),
    index('audit_event_row_idx').on(table.tableName, table.rowId),
    index('audit_event_actor_idx').on(table.actorId, table.occurredAt),
  ],
)

/**
 * A list of the clinic's own brought in (spec 0002, "Platform and settings", as ADR 0021 amends it): what it was
 * called and what it added, never the list itself. The rows it wrote name it. Written once by the practice; only
 * `revert_import()`, which the practice's role may call, says when it was taken back.
 * @public
 */
export const importBatch = pgTable(
  'import_batch',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    kind: text('kind', { enum: IMPORT_KINDS }).notNull(),
    fileName: text('file_name').notNull(),
    /** What it added; for debts, the clients who owed. */
    clients: integer('clients').notNull(),
    patients: integer('patients').notNull().default(0),
    breeds: integer('breeds').notNull().default(0),
    debtMinor: minorUnits('debt_minor').notNull().default(sql`0`),
    /** The preview it was brought in by: the same rows with the same answer. */
    previewKey: text('preview_key').notNull(),
    appliedAt: timestamp('applied_at', { withTimezone: true }).notNull().defaultNow(),
    appliedBy: uuid('applied_by')
      .notNull()
      .references(() => staffMember.id),
    revertedAt: timestamp('reverted_at', { withTimezone: true }),
    revertedBy: uuid('reverted_by').references(() => staffMember.id),
    ...standardColumns(),
  },
  (table) => [
    check('import_batch_kind_check', sql`${table.kind} in (${sqlList(IMPORT_KINDS)})`),
    check(
      'import_batch_counts_check',
      sql`${table.clients} >= 0 and ${table.patients} >= 0 and ${table.breeds} >= 0 and ${table.debtMinor} >= 0`,
    ),
    check('import_batch_reverted_check', sql`(${table.revertedAt} is null) = (${table.revertedBy} is null)`),
    index('import_batch_applied_by_idx').on(table.appliedBy),
    index('import_batch_reverted_by_idx').on(table.revertedBy),
  ],
)

/**
 * The import that wrote a row, null for one written on screen: what `revert_import()` deletes by (ADR 0021).
 * @public
 */
export const importBatchId = () => uuid('import_batch_id').references(() => importBatch.id)
