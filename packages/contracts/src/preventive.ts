import { z } from 'zod'
import { DAY_MS } from './days.js'
import { Descriptions } from './descriptions.js'
import { Names, PatientPath } from './patients.js'
import { CalendarDay, PracticeHeaders, PracticePath, VersionTag } from './practice.js'
import { Batch } from './products.js'
import { ClientName, StaffName } from './visit-parts.js'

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
  recordedBy: StaffName,
})
export type PreventiveRecord = z.infer<typeof PreventiveRecord>

/**
 * Something an animal is due for and nobody has finished: the next one under a protocol, or a recheck a visit asked for.
 * One booked is due again by itself once its appointment is cancelled, missed, or over without it (ADR 0017).
 */
export const DueItem = z.object({
  id: z.uuid(),
  /** What the next change sends back in `If-Match`. */
  version: z.number().int().positive(),
  /** Null for a recheck. */
  protocol: ProtocolName.nullable(),
  /** The visit that asked for the recheck, and what for; null for a protocol's. */
  recheck: z.object({ visitId: z.uuid(), reason: z.string().nullable() }).nullable(),
  dueOn: z.iso.date(),
  status: DueStatus.extract(OPEN_DUE_STATUSES),
  /** Who last said how it stands, when, and what they noted; null while nobody has. */
  handled: z.object({ by: StaffName, at: z.iso.datetime(), note: z.string().nullable() }).nullable(),
  /** What it is booked for, while that stands. */
  appointment: z.object({ id: z.uuid(), startsAt: z.iso.datetime() }).nullable(),
})
export type DueItem = z.infer<typeof DueItem>

/** GET /api/p/{practiceId}/patients/{patientId}/preventive response. */
export const PatientPreventive = z.object({
  /** The last given first. */
  records: z.array(PreventiveRecord),
  /** What nobody has finished yet, the first due first. */
  due: z.array(DueItem),
  /** The active protocols of the patient's species. */
  protocols: z.array(
    Protocol.extend({
      /** The products last given under it to this species, which propose it the next time. */
      productIds: z.array(z.uuid()),
    }),
  ),
})
export type PatientPreventive = z.infer<typeof PatientPreventive>

/** The longest a protocol's name, and what the passport says of a product and its batch, may be. */
export const PROTOCOL_NAME_MAX = 120
export const PASSPORT_PRODUCT_MAX = 200
export const PASSPORT_BATCH_MAX = 60

/** The path of a preventive record: its id is a UUID v7 the client generates. */
export const PreventiveRecordPath = PatientPath.extend({ recordId: z.uuidv7() })
export type PreventiveRecordPath = z.infer<typeof PreventiveRecordPath>

/** PUT /api/p/{practiceId}/patients/{patientId}/preventive/{recordId} request: something given elsewhere. */
export const NewPreventiveRecord = z
  .object({
    /** One of the active protocols of the patient's species. */
    protocolId: z.uuid(),
    /** Not after today, nor before the patient was born. */
    givenOn: CalendarDay,
    /** When the next one is due, after the day it was given; null for never. */
    nextDueOn: CalendarDay.nullable(),
    /** What the passport says was given, and its batch; blank for not known. */
    product: z.string().trim().max(PASSPORT_PRODUCT_MAX),
    batchNumber: z.string().trim().max(PASSPORT_BATCH_MAX),
  })
  .refine(({ givenOn, nextDueOn }) => nextDueOn === null || nextDueOn > givenOn, {
    path: ['nextDueOn'],
    message: 'After the day it was given',
  })
export type NewPreventiveRecord = z.infer<typeof NewPreventiveRecord>

const ProtocolNameText = z.string().trim().min(1).max(PROTOCOL_NAME_MAX).nullable()
/** A protocol's name in the languages it was given in, one at least. */
const ProtocolNames = z
  .object({ az: ProtocolNameText, ru: ProtocolNameText, en: ProtocolNameText })
  .refine((names) => Object.values(names).some(Boolean), { message: 'A name in one language at least' })

/** The path of a protocol: its id is a UUID v7 the client generates. */
export const ProtocolPath = PracticePath.extend({ protocolId: z.uuidv7() })
export type ProtocolPath = z.infer<typeof ProtocolPath>

/** GET /api/p/{practiceId}/preventive/protocols response, and what every change to one answers. */
export const Protocols = z.object({
  /** Every species', the ones no longer used too. */
  protocols: z.array(
    Protocol.extend({
      speciesId: z.uuid(),
      /** Whether something can still be given under it. */
      active: z.boolean(),
      /** What the next change sends back in `If-Match`. */
      version: z.number().int().positive(),
    }),
  ),
})
export type Protocols = z.infer<typeof Protocols>

/** PUT /api/p/{practiceId}/preventive/protocols/{protocolId} request. */
export const NewProtocol = z.object({
  speciesId: z.uuid(),
  kind: PreventiveKind,
  name: ProtocolNames,
  interval: ProtocolInterval,
})
export type NewProtocol = z.infer<typeof NewProtocol>

/** PUT /api/p/{practiceId}/preventive/protocols/{protocolId}/entry request: the protocol as it should stand. */
export const ProtocolChange = NewProtocol.pick({ name: true, interval: true }).extend({ active: z.boolean() })
export type ProtocolChange = z.infer<typeof ProtocolChange>

/** How many days of the due list one reading may cover. */
export const DUE_DAYS_MAX = 400

/** GET /api/p/{practiceId}/due query: what is due from one day to another, both included. */
export const DueQuery = z
  .object({ from: CalendarDay, until: CalendarDay })
  .refine(({ from, until }) => until >= from && Date.parse(until) - Date.parse(from) < DUE_DAYS_MAX * DAY_MS, {
    message: `From the first day to the last, ${DUE_DAYS_MAX} days at most`,
    path: ['until'],
  })
export type DueQuery = z.infer<typeof DueQuery>

/** GET /api/p/{practiceId}/due response: what is due and not finished, the first due first, for the living alone (PT-4). */
export const DueList = z.object({
  items: z.array(
    DueItem.extend({
      patient: z.object({ id: z.uuid(), name: z.string(), species: Names }),
      /** Who owns the patient today (PT-1), with the primary phone as it was typed. */
      client: ClientName.extend({ phone: z.string().nullable() }),
    }),
  ),
})
export type DueList = z.infer<typeof DueList>

/** The path of a due item. */
export const DueItemPath = PracticePath.extend({ dueItemId: z.uuid() })
export type DueItemPath = z.infer<typeof DueItemPath>

/** The longest a note on a due item, and what a recheck is for, may be. */
export const DUE_NOTE_MAX = 500
const DueText = z.string().trim().max(DUE_NOTE_MAX)

/** What somebody can say of a due item themselves: booking it does the rest. */
export const DUE_MARKS = ['contacted', 'declined', 'done'] as const satisfies readonly DueStatus[]

/** PUT /api/p/{practiceId}/due/{dueItemId} request. */
export const DueMark = z.object({
  status: z.enum(DUE_MARKS),
  /** Blank for none. */
  note: DueText,
})
export type DueMark = z.infer<typeof DueMark>

/** What marking a due item answers. */
export const DueMarked = z.object({ id: z.uuid(), version: z.number().int().positive() })
export type DueMarked = z.infer<typeof DueMarked>

/** GET and PUT /api/p/{practiceId}/visits/{visitId}/recheck response: the recheck the visit asks for, until it is done. */
export const VisitRecheck = z.object({ recheck: DueItem.nullable() })
export type VisitRecheck = z.infer<typeof VisitRecheck>

/** The headers of a change to a visit's recheck: the practice's, and the version it was made against. */
export const RecheckHeaders = PracticeHeaders.extend({
  /** The recheck's version as the person last read it, `"3"`; left out when none was asked for. Any other answers 412. */
  'if-match': VersionTag.optional(),
})
export type RecheckHeaders = z.infer<typeof RecheckHeaders>

/** PUT /api/p/{practiceId}/visits/{visitId}/recheck request: the recheck as it should stand; null takes it off. */
export const RecheckChange = z.object({
  recheck: z
    .object({
      /** By when, today or later, or the day it had. */
      dueOn: CalendarDay,
      /** What for; blank for not said. */
      reason: DueText,
    })
    .nullable(),
})
export type RecheckChange = z.infer<typeof RecheckChange>
