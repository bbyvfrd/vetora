import type { Appointment, AppointmentSummary, Me, Queue, ScheduleSetup } from '@vetora/contracts'
import { meOf } from '../test-support'

/** What the Schedule's and Today's tests stand on (#80, #81): two vets, two rooms, three types, and a Monday. */

export const me = meOf()
export const receptionist = meOf({ practice: { ...me.practice, roles: ['receptionist'] } })
export const manager = meOf({ practice: { ...me.practice, roles: ['manager'] } })
export const practicePath = `/api/p/${me.practice.id}`
export const today = '2026-10-26'

export const leyla = { id: me.id, displayName: 'Leyla Həsənova' }
export const kamran = { id: '019a3f00-0000-7000-8000-00000000a1fb', displayName: 'Kamran Quliyev' }

const vaccination = {
  id: '019a3f00-0000-7000-8000-000000000d01',
  name: { az: 'Peyvənd', ru: 'Вакцинация', en: 'Vaccination' },
}
const houseCall = {
  id: '019a3f00-0000-7000-8000-000000000d02',
  name: { az: 'Evə çağırış', ru: 'Вызов на дом', en: 'House call' },
}
const surgery = {
  id: '019a3f00-0000-7000-8000-000000000d03',
  name: { az: 'Cərrahi əməliyyat', ru: 'Операция', en: 'Surgery' },
}
export const types = { vaccination, houseCall, surgery }

export const setup: ScheduleSetup = {
  veterinarians: [kamran, leyla],
  rooms: [
    { id: '019a3f00-0000-7000-8000-000000000e01', name: '1', active: true },
    { id: '019a3f00-0000-7000-8000-000000000e02', name: 'Əməliyyat', active: false },
  ],
  types: [
    { ...vaccination, durationMinutes: 15, needsRoom: true, active: true, category: 2, houseCall: false },
    { ...surgery, durationMinutes: 120, needsRoom: true, active: false, category: 4, houseCall: false },
    { ...houseCall, durationMinutes: 60, needsRoom: false, active: true, category: null, houseCall: true },
  ],
}

const aysel = {
  id: '019a3f00-0000-7000-8000-00000000c1e1',
  firstName: 'Aysel',
  lastName: 'Məmmədova',
  patronymic: null,
}

/** Reks's vaccination with Leyla at 10:00 in Baku. */
export const booked: AppointmentSummary = {
  id: '019a3f00-0000-7000-8000-000000000f01',
  status: 'unconfirmed',
  version: 1,
  startsAt: '2026-10-26T06:00:00.000Z',
  endsAt: '2026-10-26T06:15:00.000Z',
  type: { ...vaccination, category: 2, houseCall: false },
  patient: { id: '019a3f00-0000-7000-8000-0000000000e1', name: 'Reks' },
  client: aysel,
  veterinarian: leyla,
  room: { id: '019a3f00-0000-7000-8000-000000000e01', name: '1' },
  reason: 'Quduzluq',
}

/** Mestan's house call with Kamran at 20:30 in Baku, after the hours always shown. */
export const called: AppointmentSummary = {
  ...booked,
  id: '019a3f00-0000-7000-8000-000000000f02',
  status: 'confirmed',
  startsAt: '2026-10-26T16:30:00.000Z',
  endsAt: '2026-10-26T17:30:00.000Z',
  type: { ...houseCall, category: null, houseCall: true },
  patient: { id: '019a3f00-0000-7000-8000-0000000000e2', name: 'Mestan' },
  veterinarian: kamran,
  room: null,
  reason: '',
}

/** What whoever handles the animal is told beside its name (#84). */
const bites = { id: '019a3f00-0000-7000-8000-0000000000ab', kind: 'behaviour', text: 'Dişləyir' } as const

/** An appointment as its drawer reads it. */
export const opened = (summary: AppointmentSummary, more: Partial<Appointment> = {}): Appointment => ({
  ...summary,
  notes: 'Ehtiyatlı olun',
  patient: { ...summary.patient, species: { az: 'İt', ru: 'Собака', en: 'Dog' }, breed: null, alerts: [bites] },
  client: { ...summary.client, phone: '0501234567' },
  arrivalId: null,
  visitId: null,
  ...more,
})

/** Who is waiting: an emergency that came last, and Reks for the appointment, weighed. */
export const waiting: Queue['arrivals'] = [
  {
    id: '019a3f00-0000-7000-8000-000000000a02',
    kind: 'emergency',
    arrivedAt: '2026-10-26T06:05:00.000Z',
    patient: { id: '019a3f00-0000-7000-8000-0000000000e3', name: 'Pambıq', alerts: [bites] },
    client: aysel,
    veterinarian: null,
    reason: 'Maşın vurub',
    appointment: null,
    weightKg: null,
  },
  {
    id: '019a3f00-0000-7000-8000-000000000a01',
    kind: 'booked',
    arrivedAt: '2026-10-26T05:50:00.000Z',
    patient: { ...booked.patient, alerts: [] },
    client: aysel,
    veterinarian: leyla,
    reason: 'Quduzluq',
    appointment: { id: booked.id, startsAt: booked.startsAt, type: vaccination.name },
    weightKg: 12.4,
  },
]

/** Whose tests these are, in a language. */
export const inLanguage = (who: Me, language: Me['language']): Me => ({ ...who, language })
