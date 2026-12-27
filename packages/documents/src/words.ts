import type { StockUnit } from '@vetora/contracts'
import { type Language, resources } from '@vetora/i18n'
import { formatCount, formatNumber } from '@vetora/ui'
import { createInstance, type TFunction } from 'i18next'

/**
 * How a document and the screens write the same things: a name kept in several languages, a client, an amount of a
 * product. A document is in its client's language whatever the page's, so what a number is written in is passed on.
 */

const words = createInstance()
// The resources are here, so nothing is waited for: the renderer prints as soon as it is asked.
void words.init({ resources, lng: 'en', fallbackLng: false, initAsync: false, interpolation: { escapeValue: false } })

/** The words of a language, whichever the app is in. */
export const wordsIn = (language: Language): TFunction => words.getFixedT(language)

/** Between a number and its unit, so the two never part at a line end (formats.md, Units). */
export const NBSP = '\u00a0'

/** A person's full name as the clinic writes it: last name, first name, patronymic. */
export const fullName = (client: { firstName: string | null; lastName: string | null; patronymic: string | null }) =>
  [client.lastName, client.firstName, client.patronymic].filter(Boolean).join(' ')

/** A catalog name in a language, else in another: a breed added inline has only the one it was typed in. */
export const nameIn = (names: { az: string | null; ru: string | null; en: string | null }, language: string) =>
  names[language as Language] ?? names.az ?? names.ru ?? names.en ?? ''

/** A product's name in a language, with its strength. */
export const nameOf = (item: { names: Parameters<typeof nameIn>[0]; strength: string | null }, language: string) =>
  [nameIn(item.names, language), item.strength].filter(Boolean).join(' ')

/** How each unit of stock is written: a noun with the forms its language counts by, or a symbol. */
export const unitWords = {
  tablet: { noun: 'count.tablet' },
  ampoule: { noun: 'count.ampoule' },
  ml: { symbol: 'unit.ml' },
  gram: { symbol: 'unit.g' },
  piece: { symbol: 'unit.piece' },
} as const satisfies Record<StockUnit, { noun: string } | { symbol: string }>

/** An amount of a product with its unit: "14 таблеток", "0,4 мл"; in the page's language unless another is named. */
export function amountIn(t: TFunction, amount: number, unit: StockUnit, language?: Language): string {
  const word = unitWords[unit]
  if ('noun' in word) return formatCount(amount, t(word.noun, { returnObjects: true }), language)
  return `${formatNumber(amount, { locale: language })}${NBSP}${t(word.symbol)}`
}

/** A weight as it is read (formats.md): kilograms to one decimal, grams under one kilogram. */
export const weightParts = (t: TFunction, kg: number, language?: Language) =>
  kg < 1
    ? { value: formatNumber(Math.round(kg * 1000), { locale: language }), unit: t('unit.g') }
    : { value: formatNumber(kg, { decimals: 1, locale: language }), unit: t('unit.kg') }

/** The same in one piece: "4.2 kg". */
export const weightIn = (t: TFunction, kg: number, language?: Language) => {
  const { value, unit } = weightParts(t, kg, language)
  return `${value}${NBSP}${unit}`
}
