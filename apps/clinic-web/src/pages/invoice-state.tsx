import type { Invoice, InvoiceState } from '@vetora/contracts'
import { Badge, type Status } from '@vetora/ui'
import { useTranslation } from 'react-i18next'

/** What an invoice's payments cover, as every list and card names it (story 69): a draft, unpaid, partly paid or paid. */

/** Each state's badge: money still owed is a warning, a paid invoice a success, a draft plain. */
const STATES = {
  draft: { status: 'neutral', word: 'invoice.status.draft' },
  unpaid: { status: 'warning', word: 'invoice.status.unpaid' },
  partly_paid: { status: 'warning', word: 'invoice.status.partlyPaid' },
  paid: { status: 'success', word: 'invoice.status.paid' },
  void: { status: 'neutral', word: 'invoice.status.void' },
  discarded: { status: 'neutral', word: 'invoice.status.discarded' },
} as const satisfies Record<Exclude<InvoiceState, 'none'> | 'void' | 'discarded', { status: Status; word: string }>
type Shown = keyof typeof STATES

export function stateOf({
  status,
  totalMinor,
  remainderMinor,
}: Pick<Invoice, 'status' | 'totalMinor' | 'remainderMinor'>): Shown {
  if (status !== 'issued') return status
  if (remainderMinor <= 0) return 'paid'
  return remainderMinor < totalMinor ? 'partly_paid' : 'unpaid'
}

/** The state's name. */
export const stateWord = (state: Shown) => STATES[state].word

export function InvoiceBadge({ state }: { state: Shown }) {
  const { t } = useTranslation()
  return <Badge status={STATES[state].status}>{t(STATES[state].word)}</Badge>
}
