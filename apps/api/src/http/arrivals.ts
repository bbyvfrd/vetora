import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  ArrivalPath,
  ArrivalSaved,
  ArrivalWeightPath,
  NewArrival,
  NewWeight,
  Observation,
  PracticeHeaders,
  PracticePath,
  Queue,
} from '@vetora/contracts'
import { clientNames } from '../modules/client/index.js'
import { weighArrival, weightsOfArrivals } from '../modules/clinical-record/index.js'
import { alertsOf, isAlive, patientNames } from '../modules/patient/index.js'
import { type CheckInOutcome, checkInBooked, checkInUnbooked, leaveQueue, queue } from '../modules/scheduling/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { asJson } from './observations.js'
import { practiceRoute, refusals } from './practice-context.js'
import { deceasedProblem, register } from './registration.js'

/**
 * The Queue (spec #79; ADR 0015; #81): who has arrived at the request's location and waits, checked in from an
 * appointment or without one, weighed, and taken out when they leave. The visit's own route takes them in
 * (`visits.ts`). Every id is a UUID v7 the client generates, so a retry changes nothing.
 */

const saved = { description: 'Saved', content: { 'application/json': { schema: ArrivalSaved } } }

export const queueRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/arrivals',
  middleware: [practiceRoute('keepSchedule')],
  summary: 'The Queue',
  description:
    "Who arrived today at the request's location and has not been seen, emergencies first, then by when they came, each with whom they wait for and why they came.",
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: {
    200: { description: 'Who is waiting', content: { 'application/json': { schema: Queue } } },
    ...refusals,
  },
})

export const checkInRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/arrivals/{arrivalId}',
  middleware: [practiceRoute('keepSchedule')],
  summary: 'Check in',
  description:
    'Puts a client and patient in the Queue now: those of an appointment, which then waits, or a walk-in or an emergency, what is new of them registered in the same transaction. The arrival id is a UUID v7 the client generates.',
  request: {
    params: ArrivalPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewArrival } }, required: true },
  },
  responses: {
    200: saved,
    404: { description: 'No such appointment at the location, client, vet, species or breed (problem details)' },
    409: {
      description:
        "The appointment is a house call, over, or somebody arrived for it already; the microchip is another patient's; the patient is not this client's; or the id is another arrival (problem details)",
    },
    ...refusals,
  },
})

export const leaveRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/arrivals/{arrivalId}/leave',
  middleware: [practiceRoute('keepSchedule')],
  summary: 'Take somebody out of the Queue',
  description:
    'They left without being seen, or were checked in by mistake: their appointment is confirmed again, to be rescheduled, cancelled or marked a no-show.',
  request: { params: ArrivalPath, headers: PracticeHeaders },
  responses: {
    200: saved,
    404: { description: 'No such arrival at the location (problem details)' },
    409: { description: 'They are with the vet, or were seen (problem details)' },
    ...refusals,
  },
})

export const weighRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/arrivals/{arrivalId}/weights/{observationId}',
  middleware: [practiceRoute('recordWeight')],
  summary: 'Weigh an animal in the Queue',
  description:
    'Records a weight before the visit, taken now and measured by the actor; the visit that starts from the arrival reads it as its own. The reading id is a UUID v7 the client generates.',
  request: {
    params: ArrivalWeightPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewWeight } }, required: true },
  },
  responses: {
    200: { description: 'Recorded', content: { 'application/json': { schema: Observation } } },
    404: { description: 'Nobody is waiting under the id at the location (problem details)' },
    409: { description: 'The reading id is another reading (problem details)' },
    ...refusals,
  },
})

export const getQueue: RouteHandler<typeof queueRoute, Env> = async (c) => {
  const rows = await queue()
  const patientIds = rows.map((row) => row.patientId)
  const [patients, alerts, clients, weights] = await Promise.all([
    patientNames(patientIds),
    alertsOf(patientIds),
    clientNames(rows.map((row) => row.clientId)),
    weightsOfArrivals(rows.map((row) => row.id)),
  ])
  return c.json(
    {
      arrivals: rows.map(({ clientId, patientId, arrivedAt, appointment, ...row }) => {
        const client = clients.get(clientId)
        const name = patients.get(patientId)
        // The keys hold both rows, which are never deleted (IN-6).
        if (!client || name === undefined) throw new Error('an arrival names a patient or a client not there')
        return {
          ...row,
          arrivedAt: arrivedAt.toISOString(),
          patient: { id: patientId, name, alerts: alerts.get(patientId) ?? [] },
          client,
          appointment: appointment && { ...appointment, startsAt: appointment.startsAt.toISOString() },
          weightKg: weights.get(row.id) ?? null,
        }
      }),
    },
    200,
  )
}

export const putArrival: RouteHandler<typeof checkInRoute, Env> = async (c) => {
  const { arrivalId: id } = c.req.valid('param')
  const body = c.req.valid('json')
  let outcome: CheckInOutcome
  if ('appointmentId' in body) {
    outcome = await checkInBooked(id, body.appointmentId, isAlive)
  } else {
    const registered = await register(c, body)
    if ('refusal' in registered) return registered.refusal
    const { kind, veterinarianId, reason } = body
    outcome = await checkInUnbooked({ id, ...registered, kind, veterinarianId, reason })
  }
  switch (outcome.status) {
    case 'missing':
      return problem(c, 404, 'No such appointment')
    case 'no-vet':
      return problem(c, 404, 'No such vet')
    case 'deceased':
      return deceasedProblem(c)
    case 'closed':
      return problem(c, 409, 'The appointment cannot be checked in')
    case 'waiting': {
      const title = 'The patient is in the queue already'
      return problem(c, 409, title, { errors: [{ path: ['patient'], code: 'waiting', message: title }] })
    }
    case 'taken':
      return problem(c, 409, 'The id is another arrival')
    case 'checked-in':
      return c.json({ id }, 200)
  }
}

export const postLeave: RouteHandler<typeof leaveRoute, Env> = async (c) => {
  const { arrivalId: id } = c.req.valid('param')
  switch (await leaveQueue(id)) {
    case 'missing':
      return problem(c, 404, 'No such arrival')
    case 'seen':
      return problem(c, 409, 'They are with the vet, or were seen')
    case 'left':
      return c.json({ id }, 200)
  }
}

export const putArrivalWeight: RouteHandler<typeof weighRoute, Env> = async (c) => {
  const { arrivalId, observationId: id } = c.req.valid('param')
  const outcome = await weighArrival({ id, arrivalId, kg: c.req.valid('json').value })
  switch (outcome.status) {
    case 'missing':
      return problem(c, 404, 'Nobody is waiting')
    case 'taken':
      return problem(c, 409, 'The reading id is another reading')
    case 'recorded':
    case 'existing':
      return c.json(asJson(outcome.observation), 200)
  }
}
