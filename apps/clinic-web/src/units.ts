import type { DosePerKg, StockUnit, SubstanceUnit } from '@vetora/contracts'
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

/** A number with every decimal it has, for a dose, where a thousandth can matter: "0,0005". */
export const exactNumber = (value: number) => {
  const [, fraction = ''] = value.toFixed(9).replace(/0+$/, '').split('.')
  return formatNumber(value, { decimals: fraction.length })
}

const substanceWords = { mcg: 'unit.mcg', mg: 'unit.mg', g: 'unit.g', iu: 'unit.iu' } as const satisfies Record<
  SubstanceUnit,
  string
>

/** What a dose per kg is measured in: "mg/kg". */
export const perKgUnit = (t: TFunction, unit: SubstanceUnit) => `${t(substanceWords[unit])}/${t('unit.kg')}`

/** A dose per kg with its unit: "0.05 mg/kg". */
export const perKgIn = (t: TFunction, { perKg, unit }: DosePerKg) => `${exactNumber(perKg)}${NBSP}${perKgUnit(t, unit)}`

/** A weight as a dose is worked out from it, never rounded: "4.257 kg". */
export const kgIn = (t: TFunction, kg: number) => `${exactNumber(kg)}${NBSP}${t('unit.kg')}`

/** A weight as it is read (formats.md): kilograms to one decimal, grams under one kilogram. */
export const weightParts = (t: TFunction, kg: number) =>
  kg < 1
    ? { value: formatNumber(Math.round(kg * 1000)), unit: t('unit.g') }
    : { value: formatNumber(kg, { decimals: 1 }), unit: t('unit.kg') }

/** The same in one piece: "4.2 kg". */
export const weightIn = (t: TFunction, kg: number) => {
  const { value, unit } = weightParts(t, kg)
  return `${value}${NBSP}${unit}`
}

/** A concentration: "0.5 mg/ml", "250 mg/tablet". */
export const concentrationIn = (
  t: TFunction,
  { amount, unit }: { amount: number; unit: SubstanceUnit },
  stockUnit: StockUnit,
) => `${exactNumber(amount)}${NBSP}${t(substanceWords[unit])}/${unitAfter(t, '1', stockUnit)}`

/** A file's size: whole kilobytes, or megabytes to a tenth: "2.4 MB". */
export function fileSize(t: TFunction, bytes: number): string {
  const kilobytes = bytes / 1024
  if (kilobytes < 1024) return `${formatNumber(Math.max(1, Math.round(kilobytes)))}${NBSP}${t('unit.kb')}`
  return `${formatNumber(Math.round(kilobytes / 102.4) / 10)}${NBSP}${t('unit.mb')}`
}
