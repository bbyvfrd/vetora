import { pino } from 'pino'
import { config } from './config.js'

/** JSON logs of what was printed and how long it took, never of what it says (spec 0001, "Logs, uptime, metrics"). */
export const log = pino({ level: config.LOG_LEVEL, base: { service: 'renderer' } })
