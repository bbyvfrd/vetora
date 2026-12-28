import { pino } from 'pino'

/**
 * JSON logs with no personal data (spec 0001, "Logs, uptime, metrics").
 * Request bodies are never logged; headers that carry credentials are redacted.
 * Written synchronously: each line is on stdout before the next statement runs, so a command's result printed after
 * its log is the last line a script reads (pino's buffered default crossed it on Linux, where a pipe is written at
 * once), and a fatal line before an exit is never lost. One line per request is cheap enough to write so.
 */
export const log = pino(
  {
    level: process.env.LOG_LEVEL ?? 'info',
    base: { service: 'api', env: process.env.APP_ENV ?? 'local' },
    redact: {
      paths: ['req.headers.authorization', 'req.headers.cookie', '*.password', '*.token', '*.secret'],
      censor: '[redacted]',
    },
  },
  pino.destination({ dest: 1, sync: true }),
)

/** The error and its causes, outermost first; stops after ten levels so a cycle cannot spin. */
function* causeChain(error: unknown): Generator<object> {
  let current = error
  for (let depth = 0; depth < 10 && current && typeof current === 'object'; depth++) {
    yield current
    current = (current as { cause?: unknown }).cause
  }
}

/**
 * A Postgres error's `detail`, `hint`, and `where` can contain the conflicting value
 * (spec 0001, "API conventions"); drop them before the error is logged or reported.
 * Drizzle wraps a failed query in a DrizzleQueryError whose `cause` is the Postgres error and whose
 * `params` are the request's values, so the whole cause chain is scrubbed and the params go too.
 */
export function scrubError(error: unknown): unknown {
  for (const level of causeChain(error)) {
    for (const key of ['detail', 'hint', 'where', 'internalQuery'] as const) {
      if (key in level) delete (level as Record<string, unknown>)[key]
    }
    scrubQueryParams(level)
    scrubQuotedValue(level)
  }
  return error
}

/** A message without what follows `start`, in the message and in the stack, which repeats it. */
function cutMessage(error: Error, start: number): void {
  const message = error.message.slice(0, start)
  if (error.stack?.includes(error.message)) error.stack = error.stack.replace(error.message, message)
  error.message = message
}

/**
 * Two messages quote what somebody typed: Postgres on a value it cannot read (class 22, `invalid input syntax for type
 * date: "…"`), and JSON.parse on text that is no JSON (`Unexpected token …, "…" is not valid JSON`).
 */
function scrubQuotedValue(level: object): void {
  if (!(level instanceof Error)) return
  const quotes = level instanceof SyntaxError || ('code' in level && /^22/.test(String(level.code)))
  const cut = quotes ? level.message.search(/[:,]? ?["']/) : -1
  if (cut !== -1) cutMessage(level, cut)
}

/**
 * A DrizzleQueryError carries the query's params as a property and in its message ("Failed query: …\nparams: …"),
 * which its stack repeats. The query text stays (placeholders only); the values never reach a log or Sentry.
 */
function scrubQueryParams(level: object): void {
  if (!('params' in level)) return
  delete (level as { params?: unknown }).params
  if (!(level instanceof Error)) return
  const cut = level.message.indexOf('\nparams: ')
  if (cut !== -1) cutMessage(level, cut)
}

/** The innermost cause: the Postgres error inside Drizzle's wrapper, whose `code` and message say what failed. */
export function rootCause(error: unknown): unknown {
  let root = error
  for (const level of causeChain(error)) root = level
  return root
}
