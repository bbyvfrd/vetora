import * as Sentry from '@sentry/react'
import type { RootOptions } from 'react-dom/client'
import { Unanswered } from './session'

/** Values the web container writes to /config.json at start (Kamal env), so nothing is baked into the image. */
type RuntimeConfig = {
  sentryDsn?: string
  environment?: string
  release?: string
}

export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  try {
    const response = await fetch('/config.json', { cache: 'no-store' })
    if (!response.ok) return {}
    return (await response.json()) as RuntimeConfig
  } catch {
    return {}
  }
}

function stripQuery(url: string | undefined): string | undefined {
  return url?.split('?')[0]
}

/** What may lead up to a report: the pages opened and the requests made, their addresses without a query string. */
const TRAIL = ['navigation', 'fetch', 'xhr']

/**
 * Error reporting (spec 0001, "Errors"): no personal data, no query strings, no request bodies, and no trail of clicks
 * or console lines (ADR 0023), since Sentry names what was clicked by its label, and labels hold names.
 */
export async function initErrorReporting(): Promise<void> {
  const config = await loadRuntimeConfig()
  if (!config.sentryDsn) return
  Sentry.init({
    dsn: config.sentryDsn,
    environment: config.environment ?? 'local',
    ...(config.release ? { release: config.release } : {}),
    tracesSampleRate: 0,
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
    beforeSend(event, hint) {
      // The API reports its own trouble, and a lost connection is nobody's to mend.
      if (hint.originalException instanceof Unanswered) return null
      if (event.request) {
        event.request = { url: stripQuery(event.request.url) }
      }
      delete event.user
      return event
    },
    beforeBreadcrumb(breadcrumb) {
      if (!TRAIL.includes(breadcrumb.category ?? '')) return null
      if (breadcrumb.data) {
        for (const key of ['url', 'from', 'to']) {
          if (typeof breadcrumb.data[key] === 'string') breadcrumb.data[key] = stripQuery(breadcrumb.data[key])
        }
      }
      return breadcrumb
    },
  })
}

/** What React hands on when a page breaks, on an error page's way or on nobody's: reported, and in the console as before. */
export const reportBroken: Pick<RootOptions, 'onCaughtError' | 'onUncaughtError'> = {
  onCaughtError: Sentry.reactErrorHandler((error) => console.error(error)),
  onUncaughtError: Sentry.reactErrorHandler((error) => console.error(error)),
}
