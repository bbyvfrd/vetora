import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import type { Invoice, Me } from '@vetora/contracts'
import { Banner, Button, Dialog, formatMinorUnits, formatMinorUnitsPlain, toast } from '@vetora/ui'
import { useId, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { shownInvoiceQuery } from '../api/invoices'
import { practiceParams } from '../api/practice'
import { uuidv7 } from '../ids'
import { refreshAround } from './invoice-changes'
import { RefundFields, type RefundInput, type RefundValues, refundFields } from './refund-fields'
import { stacked } from './stacked'

type SaleRefundDialogProps = {
  me: Me
  invoice: Invoice
  /** What the dialog opens with: what is above the sale's new total, or all of it before the sale is cancelled. */
  amountMinor: number
  onClose: () => void
}

/**
 * Give money back of a sale to nobody named while it is corrected (#77; spec #75): `amountMinor`, for the reason the
 * sale is corrected, unless told otherwise.
 */
export function SaleRefundDialog({ me, invoice, amountMinor, onClose }: SaleRefundDialogProps) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  // Made when the dialog opens: every try sends the same id, until one is refused.
  const [refundId, setRefundId] = useState(uuidv7)
  const [problem, setProblem] = useState<'save' | 'above'>()
  const { currency, paidMinor } = invoice
  const { queryKey } = shownInvoiceQuery(me, invoice)
  const { control, handleSubmit, formState } = useForm<RefundInput, unknown, RefundValues>({
    resolver: zodResolver(refundFields(currency, paidMinor)),
    mode: 'onTouched',
    defaultValues: {
      amount: formatMinorUnitsPlain(amountMinor, currency, i18n.language),
      method: 'cash',
      reason: invoice.replaces?.reason ?? '',
    },
  })

  const refund = handleSubmit(async ({ amount, method, reason }) => {
    setProblem(undefined)
    try {
      const { data, response } = await api.PUT('/api/p/{practiceId}/invoices/{invoiceId}/refunds/{refundId}', {
        params: {
          header: practiceParams(me).header,
          path: { practiceId: me.practice.id, invoiceId: invoice.id, refundId },
        },
        body: { amountMinor: amount, method, reason },
      })
      if (response.status === 409) {
        await queryClient.invalidateQueries({ queryKey })
        setRefundId(uuidv7())
        return setProblem('above')
      }
      if (!data) return setProblem('save')
      queryClient.setQueryData(queryKey, data)
      refreshAround(queryClient, me, data)
      toast({ title: t('toast.payment.refunded'), status: 'success' })
      onClose()
    } catch {
      setProblem('save')
    }
  })
  /** Closed after a try with no answer, which may have been saved: the page shows what the API holds. */
  const close = () => {
    if (problem) void queryClient.invalidateQueries({ queryKey })
    onClose()
  }

  return (
    <Dialog
      open
      size="sm"
      title={t('refund.title')}
      onClose={close}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={close}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={formState.isSubmitting}>
            {t('refund.title')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate style={stacked} onSubmit={refund}>
        {problem ? (
          <Banner status="danger" title={problem === 'above' ? t('error.refundAbove.title') : t('error.save.title')}>
            {problem === 'above' ? t('error.refundAbove.body') : t('error.save.body')}
          </Banner>
        ) : null}
        <RefundFields
          control={control}
          currency={currency}
          leftMinor={paidMinor}
          hint={t('balance.held', { amount: formatMinorUnits(paidMinor, currency) })}
        />
      </form>
    </Dialog>
  )
}
