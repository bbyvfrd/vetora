import { serve } from '@hono/node-server'
import { app } from './app.js'
import { config } from './config.js'
import { log } from './log.js'
import { closeBrowser } from './print.js'

const server = serve({ fetch: app.fetch, port: config.PORT, hostname: '0.0.0.0' }, ({ port }) => {
  log.info({ port }, 'renderer listening')
})

/** Clean stop on deploy: finish what is being printed, then the browser. */
function shutdown() {
  server.close(() => {
    void closeBrowser().finally(() => process.exit(0))
  })
  setTimeout(() => process.exit(1), 10_000).unref()
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
