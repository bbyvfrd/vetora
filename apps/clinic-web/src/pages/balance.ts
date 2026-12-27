import type { Currency } from '@vetora/contracts'
import { formatMinorUnits } from '@vetora/ui'
import type { TFunction } from 'i18next'

/**
 * A client's balance as the screens say it (docs/domain.md §7.4: never "balance"): what they owe as Balance due, what
 * they paid ahead as a Prepayment; undefined when neither.
 */
export function balanceText(
  t: TFunction,
  balance: { amountMinor: number; currency: Currency } | null,
): string | undefined {
  if (!balance || balance.amountMinor === 0) return undefined
  const amount = formatMinorUnits(Math.abs(balance.amountMinor), balance.currency)
  return balance.amountMinor > 0 ? t('balance.due', { amount }) : t('balance.prepayment', { amount })
}
