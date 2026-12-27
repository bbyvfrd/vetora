import { z } from 'zod'
import { Registration } from './clients.js'
import { NewObservation } from './observations.js'
import { Names, PatientAlert } from './patients.js'
import { PracticePath } from './practice.js'
import { APPOINTMENT_TEXT_MAX } from './schedule.js'
import { ClientName, StaffName } from './visit-parts.js'

/**
 * The Queue (spec #79; ADR 0015): a client and patient turning up, with an appointment or without one (SC-1), who they
 * wait for, and since when. A visit starts from its arrival.
 */

/** How somebody came: as booked, without an appointment, or as an emergency, which is seen first. */
export const ARRIVAL_KINDS = ['booked', 'walk_in', 'emergency'] as const
export const ArrivalKind = z.enum(ARRIVAL_KINDS)
export type ArrivalKind = z.infer<typeof ArrivalKind>

/** Where an arrival stands: in the Queue, with the vet, seen, or gone without being seen. */
export const ARRIVAL_STATUSES = ['waiting', 'in_room', 'done', 'left'] as const

/** The path of an arrival: its id is a UUID v7 the client generates. */
export const ArrivalPath = PracticePath.extend({ arrivalId: z.uuidv7() })
export type ArrivalPath = z.infer<typeof ArrivalPath>

/** Check in the client of an appointment. */
export const BookedArrival = z.strictObject({ appointmentId: z.uuid() })
export type BookedArrival = z.infer<typeof BookedArrival>

const UnbookedKind = z.enum(['walk_in', 'emergency'])
const Reason = z.string().trim().max(APPOINTMENT_TEXT_MAX)

/** Check in a client with no appointment, registering what is new of them. */
export const UnbookedArrival = Registration.extend({
  kind: UnbookedKind,
  /** The vet they wait for; null for whoever is free. */
  veterinarianId: z.uuid().nullable(),
  /** Why they came, in their words; the visit's note starts from it. Blank for none. */
  reason: Reason,
})
export type UnbookedArrival = z.infer<typeof UnbookedArrival>

/** PUT /api/p/{practiceId}/arrivals/{arrivalId} request. */
export const NewArrival = z.union([BookedArrival, UnbookedArrival])
export type NewArrival = z.infer<typeof NewArrival>

/** PUT /api/p/{practiceId}/arrivals/{arrivalId} response. */
export const ArrivalSaved = z.object({ id: z.uuid() })
export type ArrivalSaved = z.infer<typeof ArrivalSaved>

/** The path of a weight taken from the Queue: its id is a UUID v7 the client generates. */
export const ArrivalWeightPath = ArrivalPath.extend({ observationId: z.uuidv7() })
export type ArrivalWeightPath = z.infer<typeof ArrivalWeightPath>

/** PUT /api/p/{practiceId}/arrivals/{arrivalId}/weights/{observationId} request: a weight, in kg. */
export const NewWeight = NewObservation.refine((reading) => reading.kind === 'weight', {
  message: 'A weight',
  path: ['kind'],
})
export type NewWeight = z.infer<typeof NewWeight>

/** GET /api/p/{practiceId}/arrivals response: who is waiting at the request's location, in the order they are seen. */
export const Queue = z.object({
  /** Emergencies first, then by when they came. */
  arrivals: z.array(
    z.object({
      id: z.uuid(),
      kind: ArrivalKind,
      /** UTC instant. */
      arrivedAt: z.iso.datetime(),
      patient: z.object({ id: z.uuid(), name: z.string(), alerts: z.array(PatientAlert) }),
      client: ClientName,
      /** Who they wait for; null for whoever is free. */
      veterinarian: StaffName.nullable(),
      /** What they come for, blank for none: the appointment's, or what was said at the door. */
      reason: z.string(),
      /** The appointment they came for; null for a walk-in or an emergency. */
      appointment: z.object({ id: z.uuid(), startsAt: z.iso.datetime(), type: Names }).nullable(),
      /** The newest weight taken since they came, in kg; null when none was. */
      weightKg: z.number().nullable(),
    }),
  ),
})
export type Queue = z.infer<typeof Queue>

/**
 * PUT /api/p/{practiceId}/visits/{visitId} request (spec #79): the visit of somebody in the Queue, a house call from its
 * appointment, or a client and patient who go straight in, what is new of them registered.
 */
export const StartVisit = z.union([
  z.strictObject({ arrivalId: z.uuid() }),
  z.strictObject({ appointmentId: z.uuid() }),
  Registration.extend({
    /** How they came, for the arrival written with the visit. */
    kind: UnbookedKind.default('walk_in'),
    /** Why they came, in their words; the note starts from it. Blank for none, or for what was said when they checked in. */
    reason: Reason.default(''),
  }),
])
export type StartVisit = z.infer<typeof StartVisit>
