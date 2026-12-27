import type { DosePerKg, StockUnit, SubstanceUnit } from '@vetora/contracts'
import { amountIn, NBSP, unitWords, weightIn, weightParts } from '@vetora/documents'
import { formatNumber, parseNumber, plural } from '@vetora/ui'
import type { TFunction } from 'i18next'

/**
 * A product's stock unit in words (#43): a tablet and an ampoule are counted nouns ("0,5 таблетки", ADR 0007), the
 * others the glossary's Units, which never change after a number. What a document writes too, an amount and a weight, is
 * the documents' own.
 */

export { amountIn, NBSP, weightIn, weightParts }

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

/** What an active substance is measured in: "mg". */
export const substanceUnitIn = (t: TFunction, unit: SubstanceUnit) => t(substanceWords[unit])

/** What a dose per kg is measured in: "mg/kg". */
export const perKgUnit = (t: TFunction, unit: SubstanceUnit) => `${t(substanceWords[unit])}/${t('unit.kg')}`

/** A dose per kg with its unit: "0.05 mg/kg". */
export const perKgIn = (t: TFunction, { perKg, unit }: DosePerKg) => `${exactNumber(perKg)}${NBSP}${perKgUnit(t, unit)}`

/** A weight as a dose is worked out from it, never rounded: "4.257 kg". */
export const kgIn = (t: TFunction, kg: number) => `${exactNumber(kg)}${NBSP}${t('unit.kg')}`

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
