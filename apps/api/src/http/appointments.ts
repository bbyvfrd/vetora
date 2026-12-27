import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  Appointment,
  AppointmentChangeHeaders,
  AppointmentPath,
  AppointmentPlan,
  type AppointmentRefusal,
  Appointments,
  AppointmentsQuery,
  AppointmentTypeChange,
  AppointmentTypePath,
  AppointmentVersion,
  NewAppointment,
  NewRoom,
  PracticeHeaders,
  PracticePath,
  RoomPath,
  ScheduleSaved,
  ScheduleSetup,
  versionOfTag,
  versionTag,
} from '@vetora/contracts'
import type { Context } from 'hono'
import { clientCard, clientNames } from '../modules/client/index.js'
import { visitOfAppointment } from '../modules/clinical-record/index.js'
import { patientCard, patientNames } from '../modules/patient/index.js'
import {
  type AppointmentChange,
  appointmentsBetween,
  arrivalOf,
  bookAppointment,
  cancelAppointment,
  changeType,
  confirmAppointment,
  markNoShow,
  type PlanRefusal,
  planAppointment,
  readAppointment,
  saveRoom,
  scheduleSetup,
} from '../modules/scheduling/index.js'
import { problem } from '../platform/problem.js'
import { bookForDue } from './due.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'
import { bringProblem } from './registration.js'

/**
 * The Schedule (spec #79; ADR 0015; #80): the rooms and types appointments are booked with, and the appointments, at the
 * request's location. Booking carries the appointment's UUID v7, so a retry changes nothing; every later change carries
 * the version in `If-Match` and answers 412 when it is stale. What stands in the way of a booking answers 409 beside the
 * field it is about.
 */

const setupContent = { 'application/json': { schema: ScheduleSetup } }
const saved = { description: 'Saved', content: { 'application/json': { schema: ScheduleSaved } } }

export const scheduleSetupRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/schedule/setup',
  middleware: [practiceRoute('keepSchedule')],
  summary: 'What appointments are booked with',
  description: "The active vets, the rooms of the request's location, and every appointment type.",
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: { 200: { description: 'The vets, rooms and types', content: setupContent }, ...refusals },
})

export const saveRoomRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/schedule/rooms/{roomId}',
  middleware: [practiceRoute('setUpSchedule')],
  summary: 'Add, rename or stop booking a room',
  description:
    "Adds a room to the request's location, or changes one of its rooms. What is booked in a room that is no longer booked stays.",
  request: {
    params: RoomPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewRoom } }, required: true },
  },
  responses: {
    200: saved,
    409: { description: 'The location has a room of this name (`name_taken`), or the id is something else (`taken`)' },
    ...refusals,
  },
})

export const saveAppointmentTypeRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/schedule/types/{typeId}',
  middleware: [practiceRoute('setUpSchedule')],
  summary: 'Change an appointment type',
  description:
    'Sets how long appointments of the type last from now on, whether they take a room, and whether the type is offered. Appointments already booked keep what they had.',
  request: {
    params: AppointmentTypePath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: AppointmentTypeChange } }, required: true },
  },
  responses: {
    200: saved,
    404: { description: 'No such type (problem details)' },
    409: { description: 'A house call takes no room (problem details)' },
    ...refusals,
  },
})

export const appointmentsRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/appointments',
  middleware: [practiceRoute('keepSchedule')],
  summary: 'The appointments of some days',
  description:
    "The appointments of the request's location from one day to another, a week at most, by start; the cancelled ones are left out.",
  request: { params: PracticePath, headers: PracticeHeaders, query: AppointmentsQuery },
  responses: {
    200: { description: 'The appointments', content: { 'application/json': { schema: Appointments } } },
    ...refusals,
  },
})

export const appointmentRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/appointments/{appointmentId}',
  middleware: [practiceRoute('keepSchedule')],
  summary: 'An appointment',
  description: "The appointment with its patient, the client's phone, the arrival it had and the visit it led to.",
  request: { params: AppointmentPath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The appointment', content: { 'application/json': { schema: Appointment } } },
    404: { description: 'No such appointment at the location (problem details)' },
    ...refusals,
  },
})

const changed = { description: 'Its version', content: { 'application/json': { schema: AppointmentVersion } } }
const planRefusals =
  'The vet or the room is booked at that time (`taken`), no room is free (`none_free`), the day is over (`past`), or the type, the vet or the room is not offered (`not_offered`), each beside its field'

export const bookRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/appointments/{appointmentId}',
  middleware: [practiceRoute('keepSchedule')],
  summary: 'Book an appointment',
  description:
    "Books a registered client and patient at the request's location, unconfirmed: the type sets how long it lasts and whether it takes a room, the first free one when none is named. With a due item of the patient's, that one is booked by it. The id is a UUID v7 the client generates: the same request again changes nothing.",
  request: {
    params: AppointmentPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewAppointment } }, required: true },
  },
  responses: {
    200: changed,
    409: {
      description: `${planRefusals}; the patient is not the client's, or the due item is not the patient's, or the id is another appointment, or this one asked for otherwise`,
    },
    ...refusals,
  },
})

const changeRefusals = {
  404: { description: 'No such appointment at the location (problem details)' },
  409: { description: 'Somebody has arrived for it, or it is over (problem details)' },
  412: { description: 'Another change came first: the version is stale (problem details)' },
} as const

export const planRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/appointments/{appointmentId}/plan',
  middleware: [practiceRoute('keepSchedule')],
  summary: 'Reschedule or change an appointment',
  description:
    'Gives the appointment another type, vet, day, time, room, reason or notes, against the version in If-Match. When only the words change, its length and its room stay as they were booked.',
  request: {
    params: AppointmentPath,
    headers: AppointmentChangeHeaders,
    body: { content: { 'application/json': { schema: AppointmentPlan } }, required: true },
  },
  responses: {
    200: changed,
    ...changeRefusals,
    409: { description: `${planRefusals}; or somebody has arrived for it, or it is over` },
    ...refusals,
  },
})

const change = <Act extends 'confirm' | 'cancel' | 'no-show'>(act: Act, summary: string, description: string) =>
  createRoute({
    method: 'post',
    path: `/api/p/{practiceId}/appointments/{appointmentId}/${act}` as const,
    middleware: [practiceRoute('keepSchedule')],
    summary,
    description,
    request: { params: AppointmentPath, headers: AppointmentChangeHeaders },
    responses: {
      200: changed,
      ...changeRefusals,
      ...(act === 'no-show'
        ? { 409: { description: 'It has not begun yet, somebody has arrived for it, or it is over (problem details)' } }
        : {}),
      ...refusals,
    },
  })

export const confirmAppointmentRoute = change(
  'confirm',
  'Confirm an appointment',
  'The client says they will come, against the version in If-Match.',
)
export const cancelAppointmentRoute = change(
  'cancel',
  'Cancel an appointment',
  'Cancels the appointment and frees the vet and the room, against the version in If-Match.',
)
export const noShowRoute = change(
  'no-show',
  'Mark a no-show',
  'The client did not come: once the appointment has begun, against the version in If-Match.',
)

export const getScheduleSetup: RouteHandler<typeof scheduleSetupRoute, Env> = async (c) =>
  c.json(await scheduleSetup(), 200)

export const putRoom: RouteHandler<typeof saveRoomRoute, Env> = async (c) => {
  const { roomId: id } = c.req.valid('param')
  const outcome = await saveRoom({ id, ...c.req.valid('json') })
  if (outcome === 'saved') return c.json({ id }, 200)
  if (outcome === 'taken') return problem(c, 409, 'The id is something else')
  const title = 'The location has a room of this name'
  return problem(c, 409, title, { errors: [{ path: ['name'], code: 'name_taken', message: title }] })
}

export const putAppointmentType: RouteHandler<typeof saveAppointmentTypeRoute, Env> = async (c) => {
  const { typeId: id } = c.req.valid('param')
  switch (await changeType({ id, ...c.req.valid('json') })) {
    case 'missing':
      return problem(c, 404, 'No such appointment type')
    case 'house-call':
      return problem(c, 409, 'A house call takes no room')
    case 'saved':
      return c.json({ id }, 200)
  }
}

type Read = NonNullable<Awaited<ReturnType<typeof readAppointment>>>

/** What an appointment says of itself, but for whom it is. */
const summaryOf = ({ clientId: _client, patientId: _patient, notes: _notes, startsAt, endsAt, ...rest }: Read) => ({
  ...rest,
  startsAt: startsAt.toISOString(),
  endsAt: endsAt.toISOString(),
})

export const getAppointments: RouteHandler<typeof appointmentsRoute, Env> = async (c) => {
  const { from, to } = c.req.valid('query')
  const rows = await appointmentsBetween(from, to)
  const [patients, clients] = await Promise.all([
    patientNames(rows.map((row) => row.patientId)),
    clientNames(rows.map((row) => row.clientId)),
  ])
  return c.json(
    {
      appointments: rows.map((row) => {
        const client = clients.get(row.clientId)
        const name = patients.get(row.patientId)
        // The keys hold both rows, which are never deleted (IN-6).
        if (!client || name === undefined) throw new Error('an appointment names a patient or a client not there')
        return { ...summaryOf(row), client, patient: { id: row.patientId, name } }
      }),
    },
    200,
  )
}

export const getAppointment: RouteHandler<typeof appointmentRoute, Env> = async (c) => {
  const { appointmentId } = c.req.valid('param')
  const row = await readAppointment(appointmentId)
  if (!row) return problem(c, 404, 'No such appointment')
  const [patient, client, arrivalId, visitId] = await Promise.all([
    patientCard(row.patientId),
    clientCard(row.clientId),
    arrivalOf(appointmentId),
    visitOfAppointment(appointmentId),
  ])
  if (!patient || !client) throw new Error('an appointment names a patient or a client not there')
  c.header('etag', versionTag(row.version))
  return c.json(
    {
      ...summaryOf(row),
      notes: row.notes,
      patient: {
        id: patient.id,
        name: patient.name,
        species: patient.species,
        breed: patient.breed,
        alerts: patient.alerts,
      },
      client,
      arrivalId,
      visitId,
    },
    200,
  )
}

const REFUSED: Record<AppointmentRefusal, string> = {
  taken: 'Booked at that time',
  none_free: 'No room is free at that time',
  past: 'The day is over',
  not_offered: 'Not offered',
}

/** What stands in the way of a booking, beside its field; the rollback takes back what was written. */
const refused = (c: Context<Env>, { field, code }: PlanRefusal) =>
  problem(c, 409, REFUSED[code], { errors: [{ path: [field], code, message: REFUSED[code] }] })

/** A colleague has booked an appointment for the same thing due; the rollback takes this one back. */
const dueBookedProblem = (c: Context<Env>) =>
  problem(c, 409, 'Booked already', { errors: [{ path: ['dueItemId'], code: 'booked', message: 'Booked already' }] })

export const putAppointment: RouteHandler<typeof bookRoute, Env> = async (c) => {
  const { appointmentId: id } = c.req.valid('param')
  const input = c.req.valid('json')
  const refusal = await bringProblem(c, input.clientId, input.patientId)
  if (refusal) return refusal
  const outcome = await bookAppointment({ id, ...input })
  switch (outcome.status) {
    case 'taken':
      return problem(c, 409, 'The id is another appointment')
    case 'refused':
      return refused(c, outcome.refused)
    case 'booked':
      if (input.dueItemId) {
        const noted = await bookForDue(input.dueItemId, { patientId: input.patientId, appointmentId: id })
        if (noted === 'not-due') return problem(c, 409, 'The patient is not due for this')
        if (noted === 'booked') return dueBookedProblem(c)
      }
      return c.json({ id, version: outcome.version }, 200)
    case 'existing':
      return c.json({ id, version: outcome.version }, 200)
  }
}

/** The answer to a change against a version: the new version, or why it was not made. */
function answered(c: Context<Env>, id: string, outcome: AppointmentChange) {
  switch (outcome.status) {
    case 'missing':
      return problem(c, 404, 'No such appointment')
    case 'stale':
      return problem(c, 412, 'The appointment changed since it was read')
    case 'closed':
      return problem(c, 409, 'Somebody has arrived for the appointment, or it is over')
    case 'changed':
      c.header('etag', versionTag(outcome.version))
      return c.json({ id, version: outcome.version }, 200)
  }
}

export const putPlan: RouteHandler<typeof planRoute, Env> = async (c) => {
  const { appointmentId } = c.req.valid('param')
  const version = versionOfTag(c.req.valid('header')['if-match'])
  const outcome = await planAppointment(appointmentId, version, c.req.valid('json'))
  return outcome.status === 'refused' ? refused(c, outcome.refused) : answered(c, appointmentId, outcome)
}

export const postConfirmAppointment: RouteHandler<typeof confirmAppointmentRoute, Env> = async (c) => {
  const { appointmentId } = c.req.valid('param')
  const version = versionOfTag(c.req.valid('header')['if-match'])
  return answered(c, appointmentId, await confirmAppointment(appointmentId, version))
}

export const postCancelAppointment: RouteHandler<typeof cancelAppointmentRoute, Env> = async (c) => {
  const { appointmentId } = c.req.valid('param')
  const version = versionOfTag(c.req.valid('header')['if-match'])
  return answered(c, appointmentId, await cancelAppointment(appointmentId, version))
}

export const postNoShow: RouteHandler<typeof noShowRoute, Env> = async (c) => {
  const { appointmentId } = c.req.valid('param')
  const version = versionOfTag(c.req.valid('header')['if-match'])
  const outcome = await markNoShow(appointmentId, version)
  if (outcome.status === 'to-come') return problem(c, 409, 'The appointment has not begun yet')
  return answered(c, appointmentId, outcome)
}
