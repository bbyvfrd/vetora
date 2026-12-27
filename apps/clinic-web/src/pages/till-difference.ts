import type { Currency } from '@vetora/contracts'
import { formatMinorUnits } from '@vetora/ui'
import type { TFunction } from 'i18next'

/** The cash counted against the day's: short, over, or no difference, always said in words beside the amount. */
export function differenceText(t: TFunction, differenceMinor: number, currency: Currency): string {
  if (differenceMinor === 0) return t('till.match')
  const amount = formatMinorUnits(Math.abs(differenceMinor), currency)
  return differenceMinor < 0 ? t('till.short', { amount }) : t('till.over', { amount })
}
