import './instrument.js'
import { serve } from '@hono/node-server'
import { app } from './app.js'
import { type Config, ConfigError, loadConfig } from './platform/config.js'
import { closeDatabase } from './platform/db/index.js'
import { stopListening } from './platform/live.js'
import { log } from './platform/log.js'
import { reportError, reportsSent } from './platform/reports.js'

let config: Config
try {
  config = loadConfig()
} catch (error) {
  if (error instanceof ConfigError) {
    reportError('the API did not start', error, { variables: error.variables.join(', ') })
    await reportsSent()
    process.exit(1)
  }
  throw error
}

const server = serve({ fetch: app.fetch, port: config.PORT, hostname: '0.0.0.0' }, (info) => {
  log.info({ port: info.port, env: config.APP_ENV }, 'api listening')
})

/** Clean stop on deploy: stop accepting, finish in flight requests, close the pools. */
function shutdown(signal: NodeJS.Signals) {
  log.info({ signal }, 'shutting down')
  // The streams first: the server closes once every answer has ended.
  void stopListening()
  server.close(() => {
    void Promise.allSettled([closeDatabase(), reportsSent()]).then(() => process.exit(0))
  })
  setTimeout(() => process.exit(1), 10_000).unref()
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
