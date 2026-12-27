import { useQuery } from '@tanstack/react-query'
import type { Invoice, Me } from '@vetora/contracts'
import { Button, Dialog, InvoiceTable, Skeleton } from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { invoiceQuery } from '../api/invoices'
import { invoiceLines, invoiceTableLabels, invoiceTotals } from './invoice-table'
import { LoadProblem } from './load-problem'

type Replaced = NonNullable<Invoice['replaces']>

/** The invoice a correction left void, as it was issued (#63), and in its place the one before it, if it had one. */
export function VoidInvoiceDialog({ me, replaced, onClose }: { me: Me; replaced: Replaced; onClose: () => void }) {
  const { t, i18n } = useTranslation()
  const [shown, setShown] = useState(replaced)
  const invoice = useQuery(invoiceQuery(me, shown.id))
  const title = t('invoice.numbered', { number: shown.number })
  return (
    <Dialog
      open
      size="lg"
      title={title}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={<Button onClick={onClose}>{t('action.close')}</Button>}
    >
      <p>{`${t('invoice.status.void')} · ${shown.reason}`}</p>
      {invoice.isError ? <LoadProblem onRetry={() => void invoice.refetch()} /> : null}
      {invoice.isPending ? <Skeleton variant="block" lines={3} /> : null}
      {invoice.data ? (
        <InvoiceTable
          caption={title}
          lines={invoiceLines(t, i18n.language, invoice.data)}
          totals={invoiceTotals(t, invoice.data)}
          currency={invoice.data.currency}
          labels={invoiceTableLabels(t)}
        />
      ) : null}
      {invoice.data?.replaces ? <Replaces replaced={invoice.data.replaces} onShow={setShown} /> : null}
    </Dialog>
  )
}

/** The invoice this one took the place of, and why, opening it. */
export function Replaces({ replaced, onShow }: { replaced: Replaced; onShow: (replaced: Replaced) => void }) {
  const { t } = useTranslation()
  return (
    <Button variant="ghost" size="sm" onClick={() => onShow(replaced)}>
      {t('correction.replaces', { number: replaced.number, reason: replaced.reason })}
    </Button>
  )
}
