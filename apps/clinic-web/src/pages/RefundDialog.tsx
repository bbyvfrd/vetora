import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import { type AccountEntry, allocatePayment, type ClientAccount, type Me, splitRefund } from '@vetora/contracts'
import { Banner, Button, Dialog, formatMinorUnits, formatMinorUnitsPlain, parseMinorUnits, toast } from '@vetora/ui'
import { useId, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { clientAccountQuery } from '../api/accounts'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { uuidv7 } from '../ids'
import { balanceText } from './balance'
import { RefundFields, type RefundInput, type RefundValues, refundFields } from './refund-fields'
import { stacked } from './stacked'

/**
 * Refund a payment (#63; spec #59, story 12; ADR 0012): how much of it, all that is left unless told otherwise, how it
 * goes back, and why. Before anything is recorded it says where the money comes from, the prepayment first and then the
 * invoices the client owes again, and what they owe after it, by the arithmetic the API writes with (`splitRefund()`).
 * What a colleague gave back meanwhile is said, with what is left now.
 */

type Paid = NonNullable<AccountEntry['payment']>

/** What can still be given back of a payment: what no invoice took, and what it settles. */
export const refundable = ({ unusedMinor, settled }: Paid) =>
  settled.reduce((sum, { remainderMinor }) => sum + remainderMinor, unusedMinor)

type RefundDialogProps = {
  me: Me
  account: ClientAccount
  /** The payment as the account has it now. */
  payment: Paid
  onClose: () => void
}

export function RefundDialog({ me, account, payment, onClose }: RefundDialogProps) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  // Made once, when the dialog opens: every try sends the same id.
  const [refundId] = useState(uuidv7)
  const [problem, setProblem] = useState<'save' | 'above'>()
  const { currency } = account.debt
  const { queryKey } = clientAccountQuery(me, account.client.id)
  const leftMinor = refundable(payment)
  const money = (minor: number) => formatMinorUnits(minor, currency)
  const { control, handleSubmit, formState } = useForm<RefundInput, unknown, RefundValues>({
    resolver: zodResolver(refundFields(currency, leftMinor)),
    mode: 'onTouched',
    defaultValues: {
      amount: formatMinorUnitsPlain(leftMinor, currency, i18n.language),
      method: payment.method,
      reason: '',
    },
  })
  const typed = parseMinorUnits(useWatch({ control, name: 'amount' }), currency) ?? 0
  const { released: taken, aboveMinor } = splitRefund(Math.max(0, typed), payment.unusedMinor, payment.settled)
  const numberOf = (invoiceId: string) => payment.settled.find((item) => item.invoiceId === invoiceId)?.number ?? null
  // Of what is held for a draft that corrects an invoice nothing is owed again: it is not issued yet.
  const isHeld = (invoiceId: string | null) => invoiceId !== null && numberOf(invoiceId) === null
  const released = taken.filter(({ invoiceId }) => !isHeld(invoiceId))
  const fromHeldMinor = taken.reduce(
    (sum, { invoiceId, amountMinor }) => sum + (isHeld(invoiceId) ? amountMinor : 0),
    0,
  )
  // As their page says it: beside what stays held.
  const stillHeldMinor = account.debt.held.reduce((sum, { amountMinor }) => sum + amountMinor, 0) - fromHeldMinor
  // What they paid ahead otherwise settles the released invoices at once, the oldest first, as the API does.
  const { owed: owedAgain } = allocatePayment(
    Math.max(0, account.debt.prepaymentMinor - payment.unusedMinor),
    released.map(({ invoiceId, amountMinor }) => ({ invoiceId, remainderMinor: amountMinor })).toReversed(),
  )
  const fromPrepaymentMinor =
    typed - fromHeldMinor - owedAgain.reduce((sum, { remainderMinor }) => sum + remainderMinor, 0)

  const refund = handleSubmit(async ({ amount, method, reason }) => {
    setProblem(undefined)
    try {
      const { data, response } = await api.PUT('/api/p/{practiceId}/payments/{paymentId}/refunds/{refundId}', {
        params: {
          header: practiceParams(me).header,
          path: { practiceId: me.practice.id, paymentId: payment.id, refundId },
        },
        body: { amountMinor: amount, method, reason },
      })
      if (response.status === 409) {
        await queryClient.invalidateQueries({ queryKey })
        return setProblem('above')
      }
      if (!data) return setProblem('save')
      queryClient.setQueryData(queryKey, data)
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
          leftMinor={leftMinor}
          hint={t('refund.left', { amount: money(leftMinor) })}
        >
          <div role="status">
            {typed > 0 && aboveMinor === 0 ? (
              <>
                {fromPrepaymentMinor > 0 ? (
                  <p>{t('refund.fromPrepayment', { amount: money(fromPrepaymentMinor) })}</p>
                ) : null}
                {fromHeldMinor > 0 ? <p>{t('refund.fromHeld', { amount: money(fromHeldMinor) })}</p> : null}
                {owedAgain.map(({ invoiceId, remainderMinor }) => (
                  <p key={invoiceId}>
                    {invoiceId === null
                      ? t('refund.fromOpening', { amount: money(remainderMinor) })
                      : t('refund.fromInvoice', { number: numberOf(invoiceId) ?? '', amount: money(remainderMinor) })}
                  </p>
                ))}
                <p>
                  {`${t('refund.after')}: ${
                    balanceText(t, { amountMinor: account.balanceMinor + typed + stillHeldMinor, currency }) ??
                    t('clientAccount.nothingOwed')
                  }`}
                </p>
              </>
            ) : null}
          </div>
        </RefundFields>
      </form>
    </Dialog>
  )
}
