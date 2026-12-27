import {
  ALERT_KINDS as CONTRACT_ALERT_KINDS,
  AMENDMENT_SECTIONS as CONTRACT_AMENDMENT_SECTIONS,
  APPOINTMENT_STATUSES as CONTRACT_APPOINTMENT_STATUSES,
  ARRIVAL_KINDS as CONTRACT_ARRIVAL_KINDS,
  ARRIVAL_STATUSES as CONTRACT_ARRIVAL_STATUSES,
  DELIVERY_CURRENCY as CONTRACT_DELIVERY_CURRENCY,
  DIAGNOSIS_KINDS as CONTRACT_DIAGNOSIS_KINDS,
  DOCUMENT_KINDS as CONTRACT_DOCUMENT_KINDS,
  DUE_STATUSES as CONTRACT_DUE_STATUSES,
  FILE_KINDS as CONTRACT_FILE_KINDS,
  FILE_TYPES as CONTRACT_FILE_TYPES,
  FREQUENCIES as CONTRACT_FREQUENCIES,
  IMPORT_KINDS as CONTRACT_IMPORT_KINDS,
  MEDICINE_ROUTES as CONTRACT_MEDICINE_ROUTES,
  OPEN_DUE_STATUSES as CONTRACT_OPEN_DUE_STATUSES,
  PAYMENT_METHODS as CONTRACT_PAYMENT_METHODS,
  PREVENTIVE_KINDS as CONTRACT_PREVENTIVE_KINDS,
  PROBLEM_STATUSES as CONTRACT_PROBLEM_STATUSES,
  RESOURCE_KINDS as CONTRACT_RESOURCE_KINDS,
  STOCK_LOCATION_KINDS as CONTRACT_STOCK_LOCATION_KINDS,
  STOCK_MOVEMENT_KINDS as CONTRACT_STOCK_MOVEMENT_KINDS,
  STOCK_UNITS as CONTRACT_STOCK_UNITS,
  SUBSTANCE_UNITS as CONTRACT_SUBSTANCE_UNITS,
  allocatePayment as contractAllocatePayment,
  calculateDose as contractCalculateDose,
  isExpected as contractIsExpected,
  owedInAll as contractOwedInAll,
  splitRefund as contractSplitRefund,
} from '@vetora/contracts'
import { sql } from 'drizzle-orm'
import { customType } from 'drizzle-orm/pg-core'

/**
 * The domains every practice table shares (spec 0002, "Conventions": Money, Languages). drizzle-kit does not model
 * domains, so each is a customType naming the SQL domain, and the domain itself, with its check, is hand written at
 * the top of the practice set's first migration: one copy per practice schema, versioned with the set. Every export
 * is tagged `@public`: a module's schema.ts types its money and language columns with these, and Biome's
 * noPrivateImports lets a module import nothing from src/platform/ without the tag (biome.jsonc, package visibility
 * inside src/modules/).
 */

/**
 * A fixed value set as a quoted, comma separated SQL list, for the check a text column's value set takes (spec 0002,
 * "Conventions": Value sets): `check('patient_sex_check', sql\`${table.sex} in (${sqlList(SEXES)})\`)`.
 * @public
 */
export const sqlList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '))

/**
 * The currencies the money domain accepts; AZN only for now (spec 0002, "Money").
 * @public
 */
export const CURRENCY_CODES = ['AZN'] as const
/** @public */
export type CurrencyCode = (typeof CURRENCY_CODES)[number]

/**
 * The three languages the product ships in (spec 0002, "Languages"; AC-13).
 * @public
 */
export const LANG_CODES = ['az', 'ru', 'en'] as const
/** @public */
export type LangCode = (typeof LANG_CODES)[number]

/**
 * IN-4: money is integer minor units (bigint) beside a currency column; pg carries a bigint as text.
 * @public
 */
export const minorUnits = customType<{ data: bigint; driverData: string }>({
  dataType: () => 'minor_units',
  fromDriver: (value) => BigInt(value),
  toDriver: (value) => value.toString(),
})

/** @public */
export const currencyCode = customType<{ data: CurrencyCode; driverData: string }>({
  dataType: () => 'currency_code',
})

/** @public */
export const langCode = customType<{ data: LangCode; driverData: string }>({
  dataType: () => 'lang_code',
})

/**
 * How a medicine is given and how often, what a product is counted in and its active substance measured in, defined once in @vetora/contracts and held by the checks
 * of the Inventory and the Prescription & Dispensing tables; for a module, which may import only tagged platform exports.
 * @public
 */
export const MEDICINE_ROUTES = CONTRACT_MEDICINE_ROUTES
/** @public */
export const FREQUENCIES = CONTRACT_FREQUENCIES
/** @public */
export const STOCK_UNITS = CONTRACT_STOCK_UNITS

/**
 * What a stock location is (packages/contracts).
 * @public
 */
export const STOCK_LOCATION_KINDS = CONTRACT_STOCK_LOCATION_KINDS
/** @public */
export type StockLocationKind = (typeof STOCK_LOCATION_KINDS)[number]

/**
 * Why stock moved (packages/contracts): what `stock_movement` and `controlled_drug_entry` check.
 * @public
 */
export const STOCK_MOVEMENT_KINDS = CONTRACT_STOCK_MOVEMENT_KINDS
/** @public */
export const SUBSTANCE_UNITS = CONTRACT_SUBSTANCE_UNITS

/** @public */
export const PAYMENT_METHODS = CONTRACT_PAYMENT_METHODS

/**
 * What an amount settles, and what a client owes in all, as the take payment dialog works them out (packages/contracts).
 * @public
 */
export const allocatePayment = contractAllocatePayment
/** @public */
export const owedInAll = contractOwedInAll
/** @public */
export const splitRefund = contractSplitRefund

/**
 * The dose calculator's arithmetic (RX-5), the web app's own from @vetora/contracts, for the module that stores a dose.
 * @public
 */
export const calculateDose = contractCalculateDose

/**
 * The currency a delivery's costs are in (packages/contracts).
 * @public
 */
export const DELIVERY_CURRENCY = CONTRACT_DELIVERY_CURRENCY

/**
 * What a booking claims, and the states of an appointment and of an arrival (packages/contracts), for the Scheduling
 * tables; and whether an appointment may still be changed.
 * @public
 */
export const RESOURCE_KINDS = CONTRACT_RESOURCE_KINDS
/** @public */
export const APPOINTMENT_STATUSES = CONTRACT_APPOINTMENT_STATUSES
/** @public */
export const ARRIVAL_KINDS = CONTRACT_ARRIVAL_KINDS
/** @public */
export const ARRIVAL_STATUSES = CONTRACT_ARRIVAL_STATUSES
/** @public */
export const isExpected = contractIsExpected

/**
 * What an alert warns of, and where a problem stands (packages/contracts), for the Patient tables.
 * @public
 */
export const ALERT_KINDS = CONTRACT_ALERT_KINDS
/** @public */
export const PROBLEM_STATUSES = CONTRACT_PROBLEM_STATUSES

/**
 * How sure a diagnosis is, and what an amendment is about (packages/contracts), for the Clinical Record tables.
 * @public
 */
export const DIAGNOSIS_KINDS = CONTRACT_DIAGNOSIS_KINDS
/** @public */
export const AMENDMENT_SECTIONS = CONTRACT_AMENDMENT_SECTIONS

/**
 * What a file is and the types that may be stored (packages/contracts), for the platform's file table.
 */
export const FILE_KINDS = CONTRACT_FILE_KINDS
export const FILE_TYPES = CONTRACT_FILE_TYPES

/** What the clinic prints for a client (packages/contracts), for the platform's issued documents. */
export const DOCUMENT_KINDS = CONTRACT_DOCUMENT_KINDS

/** What an import brings in (packages/contracts), for the platform's import_batch. */
export const IMPORT_KINDS = CONTRACT_IMPORT_KINDS

/**
 * What a protocol is for, and how a due item stands (packages/contracts), for the Preventive Care tables.
 * @public
 */
export const PREVENTIVE_KINDS = CONTRACT_PREVENTIVE_KINDS
/** @public */
export const DUE_STATUSES = CONTRACT_DUE_STATUSES
/** @public */
export const OPEN_DUE_STATUSES = CONTRACT_OPEN_DUE_STATUSES
