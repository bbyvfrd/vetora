/**
 * @vetora/contracts: the zod schemas every route is declared with, the staff roles and the permission matrix both apps
 * read, and the types generated from the API's OpenAPI document (spec 0001, "Contracts"; spec #18).
 */

export * from './accounts.js'
export * from './administrations.js'
export * from './allocations.js'
export * from './auth.js'
export * from './clients.js'
export * from './controlled-drugs.js'
export * from './descriptions.js'
export * from './dose.js'
export type { components, operations, paths } from './generated/api.js'
export * from './health.js'
export * from './invoices.js'
export * from './me.js'
export * from './medicine-routes.js'
export * from './observations.js'
export * from './patients.js'
export * from './payments.js'
export * from './phone.js'
export * from './practice.js'
export * from './prescriptions.js'
export * from './products.js'
export * from './staff.js'
export * from './till.js'
export * from './visits.js'
