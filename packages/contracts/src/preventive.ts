import { z } from 'zod'
import { Descriptions } from './descriptions.js'
import { CalendarDay } from './practice.js'
import { Batch } from './products.js'

/**
 * What is given on a schedule (docs/domain.md §7.3: Vaccination; PT-3; spec #90; ADR 0017): the protocols that say how
 * long until the next one, what an animal was given under them, here or elsewhere, and what is due.
 */

/** What a protocol is for; a Vaccination is what is given under a vaccine's. */
export const PREVENTIVE_KINDS = ['vaccine', 'deworming', 'parasite'] as const
export const PreventiveKind = z.enum(PREVENTIVE_KINDS)
export type PreventiveKind = z.infer<typeof PreventiveKind>

/** The states of a due item somebody has yet to finish, and the ones that end it. */
export const OPEN_DUE_STATUSES = ['due', 'contacted', 'booked'] as const
export const DUE_STATUSES = [...OPEN_DUE_STATUSES, 'declined', 'done', 'cancelled'] as const
export const DueStatus = z.enum(DUE_STATUSES)
export type DueStatus = z.infer<typeof DueStatus>

/** How long until the next one (PT-3), in days. */
export const ProtocolInterval = z.object({
  /** From one to the next. */
  days: z.number().int().min(1).max(3650),
  /** While the animal is younger than this many weeks the next one comes sooner; null when age changes nothing. */
  young: z.object({ untilWeeks: z.number().int().min(1).max(260), days: z.number().int().min(1).max(3650) }).nullable(),
})
export type ProtocolInterval = z.infer<typeof ProtocolInterval>

const DAY_MS = 86_400_000
const plusDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)

/** The date a protocol proposes for the next one: sooner for a young animal, whose vet may still change it (PT-3). */
export function proposedNextDate(interval: ProtocolInterval, birthDate: string | null, givenOn: string): string {
  const { days, young } = interval
  const isYoung = young !== null && birthDate !== null && givenOn < plusDays(birthDate, young.untilWeeks * 7)
  return plusDays(givenOn, isYoung ? young.days : days)
}

/** One of the practice's protocols, for one species. */
export const Protocol = z.object({
  id: z.uuid(),
  kind: PreventiveKind,
  name: Descriptions,
  interval: ProtocolInterval,
})
export type Protocol = z.infer<typeof Protocol>

/** What giving something on a schedule records with it. */
export const ScheduledGiving = z.object({
  /** One of the active protocols of the patient's species. */
  protocolId: z.uuid(),
  /** When the next one is due, after today; null for never. */
  nextDueOn: CalendarDay.nullable(),
})
export type ScheduledGiving = z.infer<typeof ScheduledGiving>

/** A protocol as whatever was given under it names it. */
export const ProtocolName = Protocol.pick({ id: true, kind: true, name: true })
export type ProtocolName = z.infer<typeof ProtocolName>

/** Something the animal was given under a protocol. */
export const PreventiveRecord = z.object({
  id: z.uuid(),
  protocol: ProtocolName,
  givenOn: z.iso.date(),
  /** Null when nothing follows it. */
  nextDueOn: z.iso.date().nullable(),
  /** What was given, and where: at a visit of this clinic from a batch, or elsewhere, as the passport has it. */
  source: z.discriminatedUnion('at', [
    z.object({
      at: z.literal('visit'),
      visitId: z.uuid(),
      administrationId: z.uuid(),
      names: Descriptions,
      strength: z.string().nullable(),
      batch: Batch,
    }),
    z.object({
      at: z.literal('elsewhere'),
      product: z.string().nullable(),
      batchNumber: z.string().nullable(),
    }),
  ]),
  /** Who wrote it down. */
  recordedBy: z.object({ id: z.uuid(), displayName: z.string() }),
})
export type PreventiveRecord = z.infer<typeof PreventiveRecord>

/** GET /api/p/{practiceId}/patients/{patientId}/preventive response. */
export const PatientPreventive = z.object({
  /** The last given first. */
  records: z.array(PreventiveRecord),
  /** What nobody has finished yet, the first due first. */
  due: z.array(
    z.object({
      id: z.uuid(),
      protocol: ProtocolName,
      dueOn: z.iso.date(),
    }),
  ),
  /** The active protocols of the patient's species. */
  protocols: z.array(
    Protocol.extend({
      /** The products last given under it to this species, which propose it the next time. */
      productIds: z.array(z.uuid()),
    }),
  ),
})
export type PatientPreventive = z.infer<typeof PatientPreventive>
