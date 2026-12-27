import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  customType,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import {
  APPOINTMENT_STATUSES,
  ARRIVAL_KINDS,
  ARRIVAL_STATUSES,
  RESOURCE_KINDS,
  sqlList,
} from '../../platform/db/domains.js'
import { location, staffMember, standardColumns } from '../../platform/db/platform-tables.js'

/**
 * The Scheduling & Resources tables (spec 0002, "Data model sketch": Scheduling and Resources; ADR 0015; #80, #81).
 * What drizzle-kit does not model is written by hand in the migration: the keys to the Client and Patient modules'
 * tables, the exclusion constraint that makes double booking impossible (RS-1), the lists of status changes
 * (check_move()), the deferred check that a booking is what its type says (assert_booking(), RS-2), and the seeded types.
 */

/** The index two rooms of one name at a location run into, whatever its capitals (violatedKeyOf()). */
export const RESOURCE_ROOM_NAME = 'resource_room_name_idx'

/** A span of time, half open, as Postgres writes it. */
const tstzrange = customType<{ data: string }>({ dataType: () => 'tstzrange' })

/**
 * What an appointment, and later an admission or a boarding stay, claims for a time; owned here, by none of them (RS-1).
 * A `provider` is a staff member, who is one person wherever they work: no location, and their own name. Every other
 * kind stands at a location (IN-5) under a name the manager gives it.
 */
export const resource = pgTable(
  'resource',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    locationId: uuid('location_id').references(() => location.id),
    kind: text('kind', { enum: RESOURCE_KINDS }).notNull(),
    name: text('name'),
    staffMemberId: uuid('staff_member_id').references(() => staffMember.id),
    active: boolean('active').notNull().default(true),
    ...standardColumns(),
  },
  (table) => [
    check('resource_kind_check', sql`${table.kind} in (${sqlList(RESOURCE_KINDS)})`),
    check(
      'resource_provider_check',
      sql`case when ${table.kind} = 'provider' then ${table.staffMemberId} is not null and ${table.locationId} is null and ${table.name} is null else ${table.staffMemberId} is null and ${table.locationId} is not null and coalesce(${table.name}, '') ~ '\\S' end`,
    ),
    uniqueIndex('resource_staff_member_idx').on(table.staffMemberId),
    index('resource_location_idx').on(table.locationId),
    uniqueIndex(RESOURCE_ROOM_NAME).on(table.locationId, sql`lower(${table.name})`).where(sql`${table.kind} = 'room'`),
  ],
)

/**
 * A type of appointment, which decides how long it lasts and what it claims (RS-2). `category` is its colour on the
 * Schedule; a house call takes no room, and its visit starts without an arrival.
 */
export const appointmentType = pgTable(
  'appointment_type',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    nameAz: text('name_az').notNull(),
    nameRu: text('name_ru').notNull(),
    nameEn: text('name_en').notNull().unique(),
    durationMin: integer('duration_min').notNull(),
    requiredResourceKinds: text('required_resource_kinds', { enum: RESOURCE_KINDS }).array().notNull(),
    category: integer('category'),
    houseCall: boolean('house_call').notNull().default(false),
    needsPatient: boolean('needs_patient').notNull().default(true),
    active: boolean('active').notNull().default(true),
    sort: integer('sort').notNull().default(0),
    ...standardColumns(),
  },
  (table) => [
    check('appointment_type_duration_check', sql`${table.durationMin} between 1 and 1440`),
    check(
      'appointment_type_resource_kinds_check',
      sql`cardinality(${table.requiredResourceKinds}) > 0 and ${table.requiredResourceKinds} <@ array[${sqlList(RESOURCE_KINDS)}]`,
    ),
    check('appointment_type_category_check', sql`${table.category} between 1 and 4`),
    check(
      'appointment_type_house_call_check',
      sql`not ${table.houseCall} or ${table.requiredResourceKinds} = array['provider']`,
    ),
  ],
)

/**
 * A booked time (docs/domain.md §7.3: Appointment), which may lead to a visit, to several, or to none (SC-1). Its vet
 * and room are its claims in `resource_booking`. Its status changes as check_move() lists.
 */
export const appointment = pgTable(
  'appointment',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id),
    clientId: uuid('client_id').notNull(),
    patientId: uuid('patient_id'),
    appointmentTypeId: uuid('appointment_type_id')
      .notNull()
      .references(() => appointmentType.id),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    status: text('status', { enum: APPOINTMENT_STATUSES }).notNull().default('unconfirmed'),
    reason: text('reason'),
    notes: text('notes'),
    ...standardColumns(),
  },
  (table) => [
    check('appointment_status_check', sql`${table.status} in (${sqlList(APPOINTMENT_STATUSES)})`),
    check('appointment_ends_check', sql`${table.endsAt} > ${table.startsAt}`),
    index('appointment_location_starts_idx').on(table.locationId, table.startsAt),
    index('appointment_client_idx').on(table.clientId),
    index('appointment_patient_idx').on(table.patientId),
    index('appointment_type_idx').on(table.appointmentTypeId),
    /** What a visit's and an arrival's keys on the appointment and its patient together point at. */
    uniqueIndex('appointment_id_patient_idx').on(table.id, table.patientId),
  ],
)

/** Who claims a resource; the last two arrive with slices 8 and 10. */
export const CLAIMANT_KINDS = ['appointment', 'admission', 'boarding_stay'] as const

/**
 * A resource claimed for a time (RS-1): two active claims of one never overlap, whoever makes them. Released by its
 * status, never deleted (IN-6).
 */
export const resourceBooking = pgTable(
  'resource_booking',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    resourceId: uuid('resource_id')
      .notNull()
      .references(() => resource.id),
    period: tstzrange('period').notNull(),
    claimantKind: text('claimant_kind', { enum: CLAIMANT_KINDS }).notNull(),
    claimantId: uuid('claimant_id').notNull(),
    status: text('status', { enum: ['active', 'cancelled'] })
      .notNull()
      .default('active'),
    ...standardColumns(),
  },
  (table) => [
    check('resource_booking_claimant_kind_check', sql`${table.claimantKind} in (${sqlList(CLAIMANT_KINDS)})`),
    check('resource_booking_status_check', sql`${table.status} in ('active', 'cancelled')`),
    check('resource_booking_period_check', sql`not isempty(${table.period})`),
    index('resource_booking_resource_idx').on(table.resourceId),
    index('resource_booking_claimant_idx').on(table.claimantId),
  ],
)

/** An emergency is seen before everyone else, who are seen as they came. */
export const PRIORITIES = { emergency: 0, booked: 1, walk_in: 1 } as const satisfies Record<
  (typeof ARRIVAL_KINDS)[number],
  number
>

/**
 * A client and patient turning up (docs/domain.md §7.3: Arrival): the Queue is a location's `waiting` ones of today, by
 * `priority`, then `arrived_at`. `called_at` and `called_by` say who took them into the room, and when.
 */
export const arrival = pgTable(
  'arrival',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id),
    clientId: uuid('client_id').notNull(),
    patientId: uuid('patient_id'),
    /** Its key in the migration carries `patient_id` too: somebody arrives for their own appointment. */
    appointmentId: uuid('appointment_id'),
    /** The vet they wait for; null for whoever is free. */
    assignedToId: uuid('assigned_to_id').references(() => staffMember.id),
    /** The database clock at check in. */
    arrivedAt: timestamp('arrived_at', { withTimezone: true }).notNull().defaultNow(),
    kind: text('kind', { enum: ARRIVAL_KINDS }).notNull(),
    priority: integer('priority').notNull(),
    /** What they came for with no appointment to say it (ADR 0015). */
    reason: text('reason'),
    status: text('status', { enum: ARRIVAL_STATUSES }).notNull().default('waiting'),
    calledAt: timestamp('called_at', { withTimezone: true }),
    calledBy: uuid('called_by').references(() => staffMember.id),
    ...standardColumns(),
  },
  (table) => [
    check('arrival_kind_check', sql`${table.kind} in (${sqlList(ARRIVAL_KINDS)})`),
    check('arrival_status_check', sql`${table.status} in (${sqlList(ARRIVAL_STATUSES)})`),
    check('arrival_appointment_check', sql`(${table.kind} = 'booked') = (${table.appointmentId} is not null)`),
    check('arrival_reason_check', sql`${table.appointmentId} is null or ${table.reason} is null`),
    /** Whoever was seen was called in, by somebody. */
    check(
      'arrival_called_check',
      sql`(${table.calledAt} is null) = (${table.calledBy} is null) and (${table.status} not in ('in_room', 'done') or ${table.calledAt} is not null) and (${table.status} <> 'waiting' or ${table.calledAt} is null)`,
    ),
    index('arrival_location_arrived_idx').on(table.locationId, table.arrivedAt),
    index('arrival_client_idx').on(table.clientId),
    index('arrival_patient_idx').on(table.patientId),
    index('arrival_assigned_to_idx').on(table.assignedToId),
    index('arrival_called_by_idx').on(table.calledBy),
    index('arrival_appointment_idx').on(table.appointmentId),
    /** Somebody arrives for an appointment once, unless they left. */
    uniqueIndex('arrival_appointment_once_idx').on(table.appointmentId).where(sql`${table.status} <> 'left'`),
    uniqueIndex('arrival_id_patient_idx').on(table.id, table.patientId),
  ],
)
