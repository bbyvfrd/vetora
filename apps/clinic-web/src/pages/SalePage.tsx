import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { can, type FiscalReceipt, type Invoice, type InvoicePayments, type Me, versionTag } from '@vetora/contracts'
import {
  Banner,
  Button,
  Card,
  Dialog,
  formatDate,
  formatMinorUnits,
  formatMinorUnitsPlain,
  formatTime,
  PageBody,
  PageHeader,
  Skeleton,
  Table,
  type TableColumn,
  toast,
} from '@vetora/ui'
import { type MouseEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { shownInvoiceQuery } from '../api/invoices'
import { practiceParams } from '../api/practice'
import { invoicePaymentsQuery } from '../api/sales'
import { uuidv7 } from '../ids'
import { meQuery } from '../session'
import { wallClock } from '../time'
import { DocumentsCard } from './DocumentsCard'
import { FiscalReceiptDialog } from './FiscalReceiptDialog'
import { InvoiceCard } from './InvoiceCard'
import { refreshAround, useInvoice } from './invoice-changes'
import { LoadProblem } from './load-problem'
import { SaleClientCard } from './SaleClientCard'
import { SaleRefundDialog } from './SaleRefundDialog'
import { TakePaymentDialog } from './TakePaymentDialog'

/**
 * One sale over the counter (#76, #77; spec #75; ADR 0014): its products in the invoice card, who it is to, and its
 * payments, each with its fiscal receipt. A new one is this page under an id nothing has yet. Take payment issues it,
 * for nobody named only paid in full. Goods that come back are taken off after Correct invoice, which opens the draft in
 * its place here: what was paid above its new total is refunded first, and one with nothing left on it is cancelled.
 */
export function SalePage({ invoiceId }: { invoiceId: string }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { data: me } = useSuspenseQuery(meQuery)
  // Who it is to, until its first product creates it.
  const [chosen, setChosen] = useState<string | null>(null)
  const invoice = useInvoice(me, { id: invoiceId, visitId: null, clientId: chosen })
  const [open, setOpen] = useState<'payment' | 'refund' | 'cancel' | 'refund-all'>()
  const { current } = invoice
  const close = () => setOpen(undefined)
  const toSale = (id: string) => void navigate({ to: '/sales/$invoiceId', params: { invoiceId: id } })
  const back = {
    label: t('sales.title'),
    href: '/sales',
    onClick: (event: MouseEvent) => {
      event.preventDefault()
      void navigate({ to: '/sales' })
    },
  }
  const clientId = current ? current.clientId : chosen
  const draft = current?.status === 'draft'
  const owed =
    current && (draft || current.status === 'issued') && current.lines.length > 0 && current.remainderMinor > 0
  // Of a sale to nobody named, what was paid is only held for it while it is corrected.
  const heldMinor = draft && clientId === null ? current.paidMinor : 0
  const aboveMinor = draft ? Math.max(0, heldMinor - current.totalMinor) : 0
  const refunds = can(me.practice.roles, 'refundPayments')
  return (
    <>
      <PageHeader
        title={current === null ? t('sale.new') : t('sale.title')}
        back={back}
        actions={
          current ? (
            <>
              {draft ? <Button onClick={() => setOpen('cancel')}>{t('sale.cancel')}</Button> : null}
              {draft ? null : (
                <Button icon="add" onClick={() => toSale(uuidv7())}>
                  {t('sale.new')}
                </Button>
              )}
              {owed ? (
                <Button variant="primary" icon="payments" onClick={() => setOpen('payment')}>
                  {t('payment.take')}
                </Button>
              ) : null}
            </>
          ) : undefined
        }
      />
      <PageBody>
        {current && aboveMinor > 0 ? (
          <Banner
            status="warning"
            title={t('warning.refundFirst.title', { amount: formatMinorUnits(aboveMinor, current.currency) })}
            action={refunds ? { label: t('refund.open'), onClick: () => setOpen('refund') } : undefined}
          >
            {t('warning.refundFirst.body')}
          </Banner>
        ) : null}
        <InvoiceCard me={me} invoice={invoice} onCorrected={toSale} />
        {current === undefined ? null : (
          <SaleClientCard
            me={me}
            clientId={clientId}
            onChange={
              current === null ? setChosen : draft && !current.replaces ? (id) => void invoice.setClient(id) : undefined
            }
          />
        )}
        {current && current.paidMinor > 0 ? <PaymentsCard me={me} invoice={current} /> : null}
        {current?.number ? <DocumentsCard me={me} of={{ invoiceId: current.id }} /> : null}
      </PageBody>
      {open === 'payment' && current ? (
        <TakePaymentDialog me={me} clientId={clientId} invoice={current} onClose={close} />
      ) : null}
      {open === 'refund' && current ? (
        <SaleRefundDialog me={me} invoice={current} amountMinor={aboveMinor} onClose={close} />
      ) : null}
      {open === 'refund-all' && current ? (
        <SaleRefundDialog me={me} invoice={current} amountMinor={heldMinor} onClose={close} />
      ) : null}
      {open === 'cancel' && current ? (
        <CancelSaleDialog
          me={me}
          invoice={current}
          heldMinor={heldMinor}
          onRefund={refunds ? () => setOpen('refund-all') : undefined}
          onChanged={() => void invoice.reload()}
          onClose={close}
        />
      ) : null}
    </>
  )
}

type Payment = InvoicePayments['payments'][number]

/** What was paid of the sale, each payment with its fiscal receipt (BL-4). */
function PaymentsCard({ me, invoice }: { me: Me; invoice: Invoice }) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const query = invoicePaymentsQuery(me, invoice.id)
  const payments = useQuery(query)
  const [recording, setRecording] = useState<{ paymentId: string; standing: FiscalReceipt | null }>()
  const columns: TableColumn<Payment>[] = [
    {
      key: 'occurredAt',
      header: t('till.time'),
      render: ({ occurredAt }) => {
        const taken = wallClock(occurredAt, me.practice.timeZone)
        return `${formatDate(taken)}, ${formatTime(taken)}`
      },
    },
    { key: 'method', header: t('payment.method'), render: ({ method }) => t(`payment.${method}`) },
    { key: 'receivedBy', header: t('till.receivedBy'), render: ({ receivedBy }) => receivedBy.displayName },
    {
      key: 'receipt',
      header: t('receipt.number'),
      render: ({ id, fiscalReceipt }) => (
        <>
          {fiscalReceipt?.number}
          <Button variant="ghost" size="sm" onClick={() => setRecording({ paymentId: id, standing: fiscalReceipt })}>
            {fiscalReceipt ? t('receipt.correct') : t('receipt.add')}
          </Button>
        </>
      ),
    },
    {
      key: 'amountMinor',
      header: t('clientAccount.amount'),
      numeric: true,
      render: ({ amountMinor }) => formatMinorUnitsPlain(amountMinor, invoice.currency, i18n.language),
    },
  ]
  return (
    <Card title={t('sale.payments')} padding="none">
      {payments.isError ? <LoadProblem onRetry={() => void payments.refetch()} /> : null}
      {payments.isPending ? <Skeleton variant="block" lines={2} /> : null}
      {payments.data ? (
        <Table
          caption={t('sale.payments')}
          columns={columns}
          rows={payments.data}
          rowKey={({ id }) => id}
          emptyText={t('empty.clientAccount.title')}
        />
      ) : null}
      {recording ? (
        <FiscalReceiptDialog
          me={me}
          {...recording}
          onChanged={() => void queryClient.invalidateQueries({ queryKey: query.queryKey })}
          onClose={() => setRecording(undefined)}
        />
      ) : null}
    </Card>
  )
}

type CancelSaleDialogProps = {
  me: Me
  invoice: Invoice
  /** What nobody named paid of it, which is refunded before it is cancelled. */
  heldMinor: number
  /** Open the refund; left out for whoever may not give money back. */
  onRefund?: () => void
  /** A colleague changed it first: read it again. */
  onChanged: () => void
  onClose: () => void
}

function CancelSaleDialog({ me, invoice, heldMinor, onRefund, onChanged, onClose }: CancelSaleDialogProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const money = (minor: number) => formatMinorUnits(minor, invoice.currency)
  const cancel = useMutation({
    mutationFn: async (): Promise<'cancelled' | 'changed'> => {
      const { response } = await api.POST('/api/p/{practiceId}/invoices/{invoiceId}/discard', {
        params: {
          header: { ...practiceParams(me).header, 'if-match': versionTag(invoice.version) },
          path: { practiceId: me.practice.id, invoiceId: invoice.id },
        },
      })
      if (response.ok) return 'cancelled'
      if (response.status === 412 || response.status === 409) return 'changed'
      throw new Error(`cancel sale answered ${response.status}`)
    },
    onSuccess: async (outcome) => {
      if (outcome === 'changed') return onChanged()
      toast({ title: t('toast.sale.cancelled'), status: 'success' })
      // In its place in the history: there is nothing to go back to.
      await navigate({ to: '/sales', replace: true })
      queryClient.removeQueries({ queryKey: shownInvoiceQuery(me, invoice).queryKey })
      refreshAround(queryClient, me, invoice)
    },
  })
  return (
    <Dialog
      open
      size="sm"
      title={t('confirm.saleCancel.title')}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={onClose}>{t('confirm.saleCancel.back')}</Button>
          {heldMinor === 0 ? (
            <Button variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()}>
              {t('sale.cancel')}
            </Button>
          ) : onRefund ? (
            <Button variant="primary" onClick={onRefund}>
              {t('refund.open')}
            </Button>
          ) : null}
        </>
      }
    >
      {cancel.isError ? (
        <Banner status="danger" title={t('error.save.title')}>
          {t('error.save.body')}
        </Banner>
      ) : cancel.data === 'changed' ? (
        <Banner status="danger" title={t('error.saleChanged.title')}>
          {t('error.saleChanged.body')}
        </Banner>
      ) : null}
      <p>
        {heldMinor > 0
          ? t('confirm.saleCancel.refund', { amount: money(heldMinor) })
          : invoice.paidMinor > 0
            ? t('confirm.saleCancel.prepayment', { amount: money(invoice.paidMinor) })
            : t('confirm.saleCancel.body')}
      </p>
    </Dialog>
  )
}
