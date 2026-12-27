import { startReporting } from './platform/reports.js'

/** Loaded first by every entry point that reports its errors, so that Sentry sees what the others load. */
startReporting(process.env)
