import type { StockUnit } from '@vetora/contracts'
import { formatCount, formatNumber, parseNumber, plural } from '@vetora/ui'
import type { TFunction } from 'i18next'

/**
 * A product's stock unit in words (#43): a tablet and an ampoule are counted nouns ("0,5 таблетки", ADR 0007), the
 * others the glossary's Units, which never change after a number.
 */

/** Between a number and its unit, so the two never part at a line end (formats.md, Units). */
export const NBSP = ' '

/** How each unit is written: a noun with the forms its language counts by, or a symbol. */
const unitWords = {
  tablet: { noun: 'count.tablet' },
  ampoule: { noun: 'count.ampoule' },
  ml: { symbol: 'unit.ml' },
  gram: { symbol: 'unit.g' },
  piece: { symbol: 'unit.piece' },
} as const satisfies Record<StockUnit, { noun: string } | { symbol: string }>

/** An amount of a product with its unit: "14 таблеток", "0,4 мл". */
export function amountIn(t: TFunction, amount: number, unit: StockUnit): string {
  const words = unitWords[unit]
  if ('noun' in words) return formatCount(amount, t(words.noun, { returnObjects: true }))
  return `${formatNumber(amount)}${NBSP}${t(words.symbol)}`
}

/** The unit alone, after what is typed in a field: it agrees with the number once there is one. */
export function unitAfter(t: TFunction, typed: string, unit: StockUnit): string {
  const words = unitWords[unit]
  if ('noun' in words) return plural(parseNumber(typed) ?? 1, t(words.noun, { returnObjects: true }))
  return t(words.symbol)
}
