import * as Sentry from '@sentry/node'
import type { Logger } from 'pino'
import { log as baseLog, scrubError } from './log.js'

/**
 * Error reports (spec 0001, "Errors"; #118): what something of ours failed at reaches the operator through Sentry, with
 * a stack, ids and nothing about a person. `instrument.ts` starts it, before anything else is loaded; the rest of the
 * API and its commands report through reportError(). Without an address nothing leaves, which is the local setup.
 */

type ReportingEnv = {
  SENTRY_DSN_API?: string
  APP_ENV?: string
  KAMAL_VERSION?: string
}

/** Start the reports when the environment has an address for them; every kind of data Sentry could add stays off. */
export function startReporting({ SENTRY_DSN_API: dsn, APP_ENV, KAMAL_VERSION }: ReportingEnv): void {
  if (!dsn) return
  Sentry.init({
    dsn,
    environment: APP_ENV ?? 'local',
    ...(KAMAL_VERSION ? { release: KAMAL_VERSION } : {}),
    tracesSampleRate: 0,
    // What led to an error is in the log, by the request's id; the trail Sentry keeps would copy the log's lines.
    maxBreadcrumbs: 0,
    // Sentry v11 replaced `sendDefaultPii` with `dataCollection`; every category is off here.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    },
    beforeSend(event) {
      if (event.request) event.request = { method: event.request.method, url: event.request.url?.split('?')[0] }
      delete event.user
      return event
    },
  })
}

/** What a report or a log line may say beside the error: ids, counts, durations, statuses. */
type Facts = Record<string, string | number | boolean | undefined>

/**
 * Something of ours failed: scrub the error, log it and report it, once, where it is caught. A refusal is no failure
 * (a rule, a stale page, a wrong password) and never comes here.
 */
export function reportError(message: string, error: unknown, facts: Facts = {}, log: Logger = baseLog): void {
  scrubError(error)
  log.error({ ...facts, err: error }, message)
  Sentry.captureException(error, { extra: { ...facts, message } })
}

/** Longest a process that is about to end waits for its last reports to leave. */
const LEAVE_WITHIN_MS = 5_000

/** Wait for what was reported to leave; what a process that ends calls last. */
export async function reportsSent(): Promise<void> {
  await Sentry.flush(LEAVE_WITHIN_MS)
}

/**
 * Work that has to happen by the clock: the monitor of that name hears of its start and its end, so the operator hears of
 * a time that passed without it, and of a failure at once.
 */
export function expectedAt<T>(monitor: string, crontab: string, work: () => Promise<T>): Promise<T> {
  return Sentry.withMonitor(monitor, work, {
    schedule: { type: 'crontab', value: crontab },
    timezone: 'Etc/UTC',
    // Minutes: how late it may start, and how long it may take.
    checkinMargin: 60,
    maxRuntime: 120,
    failureIssueThreshold: 1,
  })
}

/** How a test report went: taken by Sentry, refused with a status, or without an answer. */
export type TestReport = 'taken' | 'no-address' | 'no-answer' | { refused: number }

/** Send one report whose only purpose is to arrive, and say whether it was taken. */
export async function sendTestReport(): Promise<TestReport> {
  const client = Sentry.getClient()
  if (!client?.getDsn()) return 'no-address'
  let status: number | undefined
  client.on('afterSendEvent', (_event, answer) => {
    status = answer?.statusCode
  })
  Sentry.captureException(new Error('A test report, sent by hand: nothing is wrong'))
  await reportsSent()
  if (status === undefined) return 'no-answer'
  return status < 300 ? 'taken' : { refused: status }
}
