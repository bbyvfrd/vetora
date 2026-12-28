import './instrument.js'
import { log as baseLog } from './platform/log.js'
import { sendTestReport } from './platform/reports.js'

/**
 * `report-test-error`: sends one error report, so that the way from the server to the operator's inbox is proven when
 * it is set up and whenever it is doubted (#118; infra/runbook.md). On a server `node apps/api/dist/report-test-error.js`
 * through `kamal app exec`.
 *
 * Exit codes: 0 Sentry took it, 1 SENTRY_DSN_API is not set or is no DSN, or Sentry refused it or did not answer.
 */
const log = baseLog.child({ command: 'report-test-error' })

const outcome = await sendTestReport()
if (outcome === 'taken') log.info('Sentry took the report; it should be in the inbox within minutes')
else if (outcome === 'no-address') log.error('SENTRY_DSN_API is not set, or is no DSN, so no error is reported')
else if (outcome === 'no-answer') log.error('Sentry did not answer')
else log.error({ status: outcome.refused }, 'Sentry refused the report')
// Ended here: a request that Sentry never answers would keep the process waiting for it.
process.exit(outcome === 'taken' ? 0 : 1)
