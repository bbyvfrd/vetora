import { z } from 'zod'
import { DAY_MS } from './days.js'
import { BreedNames, Names, PatientAlert } from './patients.js'
import { CalendarDay, PracticeHeaders, PracticePath, VersionTag } from './practice.js'
import { ClientName, StaffName } from './visit-parts.js'

/**
 * The Schedule (spec #79; ADR 0015): the vets, rooms and appointment types a booking is made of, and the appointments,
 * each a claim on a vet's and a room's time that nothing else can take (RS-1), as long as its type says (RS-2). An
 * appointment is a booked time, never a visit (SC-1). Days and times travel in the clinic's own clock.
 */

/** What a booking can claim: spec 0002's four kinds, of which appointments take a vet (`provider`) and a room. */
export const RESOURCE_KINDS = ['room', 'cage', 'table', 'provider'] as const

/** The states of an appointment, one at a time (the design system's seven). */
export const APPOINTMENT_STATUSES = [
  'unconfirmed',
  'confirmed',
  'waiting',
  'in_progress',
  'completed',
  'cancelled',
  'no_show',
] as const
export const AppointmentStatus = z.enum(APPOINTMENT_STATUSES)
export type AppointmentStatus = z.infer<typeof AppointmentStatus>

/** Whether an appointment can still be moved, confirmed, cancelled or marked a no-show: nobody has arrived for it. */
export const isExpected = (status: AppointmentStatus): boolean => status === 'unconfirmed' || status === 'confirmed'

/** A type's shortest and longest length, in minutes, and the step between two. */
export const APPOINTMENT_MINUTES = { min: 5, max: 480, step: 5 } as const

/** The longest a room's name may be. */
export const ROOM_NAME_MAX = 50

/** How many days one reading of the Schedule may cover. */
export const SCHEDULE_DAYS_MAX = 7

/** PUT /api/p/{practiceId}/schedule/rooms/{roomId} request: a new room of the request's location, or its new name. */
export const NewRoom = z.object({
  name: z.string().trim().min(1).max(ROOM_NAME_MAX),
  /** False once it is no longer booked; what is booked in it stays. */
  active: z.boolean(),
})
export type NewRoom = z.infer<typeof NewRoom>

/** The path of a room: a new one's id is a UUID v7 the client generates. */
export const RoomPath = PracticePath.extend({ roomId: z.uuidv7() })
export type RoomPath = z.infer<typeof RoomPath>

/** PUT /api/p/{practiceId}/schedule/types/{typeId} request; appointments already booked keep what they had. */
export const AppointmentTypeChange = z.object({
  /** How long an appointment of this type lasts (RS-2). */
  durationMinutes: z
    .number()
    .int()
    .min(APPOINTMENT_MINUTES.min)
    .max(APPOINTMENT_MINUTES.max)
    .multipleOf(APPOINTMENT_MINUTES.step),
  /** Whether it takes a room beside the vet; a house call never does. */
  needsRoom: z.boolean(),
  /** Whether it is offered for new appointments. */
  active: z.boolean(),
})
export type AppointmentTypeChange = z.infer<typeof AppointmentTypeChange>

/** The path of an appointment type. */
export const AppointmentTypePath = PracticePath.extend({ typeId: z.uuid() })
export type AppointmentTypePath = z.infer<typeof AppointmentTypePath>

/** The Schedule's colours, by number (the design system's appointment categories). */
const Category = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)])

/** GET /api/p/{practiceId}/schedule/setup response: what appointments are booked with at the request's location. */
export const ScheduleSetup = z.object({
  /** The active vets of the practice, by name. */
  veterinarians: z.array(StaffName),
  /** The rooms of the location, those no longer booked too. */
  rooms: z.array(NewRoom.extend({ id: z.uuid() })),
  /** Every type, in the order they are offered. */
  types: z.array(
    AppointmentTypeChange.extend({
      id: z.uuid(),
      name: Names,
      /** Its colour on the Schedule; null leaves it white. */
      category: Category.nullable(),
      /** The vet goes to the client: no room, no arrival. */
      houseCall: z.boolean(),
    }),
  ),
})
export type ScheduleSetup = z.infer<typeof ScheduleSetup>

/** What saving a room or a type answers. */
export const ScheduleSaved = z.object({ id: z.uuid() })
export type ScheduleSaved = z.infer<typeof ScheduleSaved>

/** A time of day, `HH:MM`, on the clinic's 24 hour clock. */
export const TimeOfDay = z.iso.time({ precision: -1 })
export type TimeOfDay = z.infer<typeof TimeOfDay>

/** The longest a reason or notes may be. */
export const APPOINTMENT_TEXT_MAX = 500
const Text = z.string().trim().max(APPOINTMENT_TEXT_MAX)

/** What an appointment is, whoever it is for. PUT …/appointments/{appointmentId}/plan request. */
export const AppointmentPlan = z.object({
  typeId: z.uuid(),
  veterinarianId: z.uuid(),
  /** Today or later. */
  day: CalendarDay,
  time: TimeOfDay,
  /** The room, for a type that takes one; null takes the first free one. */
  roomId: z.uuid().nullable(),
  /** Why the client comes, in their words; the visit's note starts from it. Blank for none. */
  reason: Text,
  /** For the clinic: a ramp, a nervous dog. Blank for none. */
  notes: Text,
})
export type AppointmentPlan = z.infer<typeof AppointmentPlan>

/** PUT /api/p/{practiceId}/appointments/{appointmentId} request: a registered client and their patient. */
export const NewAppointment = AppointmentPlan.extend({
  clientId: z.uuid(),
  patientId: z.uuid(),
  /** What the patient is due for and is booked for by this (spec #90). */
  dueItemId: z.uuid().optional(),
})
export type NewAppointment = z.infer<typeof NewAppointment>

/** The path of an appointment: its id is a UUID v7 the client generates when it books. */
export const AppointmentPath = PracticePath.extend({ appointmentId: z.uuidv7() })
export type AppointmentPath = z.infer<typeof AppointmentPath>

/** The headers of a change to an appointment: the version it was made against. */
export const AppointmentChangeHeaders = PracticeHeaders.extend({ 'if-match': VersionTag })
export type AppointmentChangeHeaders = z.infer<typeof AppointmentChangeHeaders>

/** What a booking or a change to an appointment answers. */
export const AppointmentVersion = z.object({ id: z.uuid(), version: z.number().int().positive() })
export type AppointmentVersion = z.infer<typeof AppointmentVersion>

/**
 * Why a booking is refused, beside the field it is about: `taken`, the vet or the room is booked then; `none_free`, no
 * room is; `past`, the day is over; `not_offered`, the type, the vet or the room is no longer offered.
 */
export const APPOINTMENT_REFUSALS = ['taken', 'none_free', 'past', 'not_offered'] as const
export type AppointmentRefusal = (typeof APPOINTMENT_REFUSALS)[number]

/** An appointment as the Schedule draws it. */
export const AppointmentSummary = z.object({
  id: z.uuid(),
  status: AppointmentStatus,
  /** What the next change sends back in `If-Match`. */
  version: z.number().int().positive(),
  /** UTC instants, shown in the practice's time zone. */
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  type: z.object({ id: z.uuid(), name: Names, category: Category.nullable(), houseCall: z.boolean() }),
  patient: z.object({ id: z.uuid(), name: z.string() }),
  client: ClientName,
  veterinarian: StaffName,
  /** Null for a type that takes none. */
  room: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  /** Blank for none. */
  reason: z.string(),
})
export type AppointmentSummary = z.infer<typeof AppointmentSummary>

/** GET /api/p/{practiceId}/appointments query: the days, both included, at most SCHEDULE_DAYS_MAX of them. */
export const AppointmentsQuery = z
  .object({ from: CalendarDay, to: CalendarDay })
  .refine(({ from, to }) => to >= from && Date.parse(to) - Date.parse(from) < SCHEDULE_DAYS_MAX * DAY_MS, {
    message: `From the first day to the last, ${SCHEDULE_DAYS_MAX} days at most`,
    path: ['to'],
  })
export type AppointmentsQuery = z.infer<typeof AppointmentsQuery>

/** GET /api/p/{practiceId}/appointments response: by start; a cancelled one is left out, a no-show stays. */
export const Appointments = z.object({ appointments: z.array(AppointmentSummary) })
export type Appointments = z.infer<typeof Appointments>

/** GET /api/p/{practiceId}/appointments/{appointmentId} response: the appointment opened. */
export const Appointment = AppointmentSummary.extend({
  /** Blank for none. */
  notes: z.string(),
  patient: AppointmentSummary.shape.patient.extend({
    species: Names,
    breed: BreedNames.nullable(),
    alerts: z.array(PatientAlert),
  }),
  client: ClientName.extend({
    /** The primary phone as it was typed. */
    phone: z.string().nullable(),
  }),
  /** The arrival that is waiting or in the room for it; null when nobody has come. */
  arrivalId: z.uuid().nullable(),
  /** The visit it led to; null until it starts. */
  visitId: z.uuid().nullable(),
})
export type Appointment = z.infer<typeof Appointment>
