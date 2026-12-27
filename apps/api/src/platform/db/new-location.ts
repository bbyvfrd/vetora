import type { LangCode } from './domains.js'

/** What every location starts with (spec 0002; ADR 0020), provisioned or added by its manager: a Store and a room. */

/**
 * What a location's first stock location is called, in the practice's default language (spec #41, "Schema"); the
 * products_and_stock migration names those of the practices that existed the same way.
 * @public
 */
export const STORE_NAMES: Record<LangCode, string> = { az: 'Anbar', ru: 'Склад', en: 'Store' }

/**
 * What a location's first room is called, in any language; the manager gives it a better name (#80).
 * @public
 */
export const FIRST_ROOM = '1'
