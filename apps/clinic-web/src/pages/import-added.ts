import type { Imports } from '@vetora/contracts'
import { formatCount, formatMinorUnits } from '@vetora/ui'
import type { TFunction } from 'i18next'

export type MadeImport = Imports['imports'][number]

/** What an import added: so many clients, patients and breeds, or so many clients who owe so much. */
export function addedBy(
  t: TFunction,
  {
    kind,
    clients,
    patients,
    breeds,
    debtMinor,
    currency,
  }: Omit<MadeImport, 'id' | 'fileName' | 'importedAt' | 'importedBy' | 'reverted'>,
): string {
  const people = formatCount(clients, t('count.client', { returnObjects: true }))
  if (kind === 'debts') return t('import.owed', { clients: people, amount: formatMinorUnits(debtMinor, currency) })
  return [
    clients > 0 && people,
    patients > 0 && formatCount(patients, t('count.patient', { returnObjects: true })),
    breeds > 0 && formatCount(breeds, t('count.breed', { returnObjects: true })),
  ]
    .filter(Boolean)
    .join(', ')
}
