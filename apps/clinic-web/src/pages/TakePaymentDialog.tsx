import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  allocatePayment,
  type ClientDebt,
  FiscalReceiptNumber,
  type Invoice,
  type Me,
  type NewPayment,
  type Owed,
  owedInAll,
  PAYMENT_MAX_MINOR,
  PAYMENT_METHODS,
  PaymentMethod,
  versionTag,
} from '@vetora/contracts'
import {
  Banner,
  Button,
  Dialog,
  formatMinorUnits,
  formatMinorUnitsPlain,
  parseMinorUnits,
  RadioGroup,
  Skeleton,
  TextField,
  toast,
} from '@vetora/ui'
import { useId, useState } from 'react'
import { Controller, useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { clientAccountQuery } from '../api/accounts'
import { api } from '../api/client'
import { shownInvoiceQuery } from '../api/invoices'
import { clientDebtQuery } from '../api/payments'
import { practiceParams } from '../api/practice'
import { refusalsOf } from '../api/refusals'
import { uuidv7 } from '../ids'
import { refreshAround } from './invoice-changes'
import { LoadProblem } from './load-problem'
import { stacked } from './stacked'
import { typedAmount } from './typed-amount'

/**
 * The take payment dialog (#26; spec #18, "Web app": the take payment dialog; stories 62 to 66): the amount prefilled
 * with what is still owed on the invoice, typed in manat with up to two decimals and turned into qəpik by the money
 * wrapper (IN-4), cash, card or a bank transfer, and Record payment. A smaller amount is a part payment (BL-5). A
 * larger one goes to the client's earlier invoices, then stays as a Prepayment, and the dialog says how much before it
 * is recorded, by the same rule the API settles by (#61, `allocatePayment()`); one press fills in all they owe. For cash
 * it takes what the client handed over and says the change. The payment's id is made once, when the dialog opens, so a
 * retry changes nothing; it is taken against the invoice's version and the debt as it was read, and a draft invoice is
 * issued by it. The answer, the invoice as it now stands, takes the card's place; the owner's Balance due and Visits
 * today are asked again. From the client's page (#62) there is no invoice: the amount starts at all they owe, which
 * settles their oldest invoices, and the answer is their account. A sale to nobody named (#76) takes exactly what is left
 * of it, since nobody could be asked for the rest or keep what is above it. The fiscal receipt's number can be typed
 * with it.
 */

/** The form's fields; what was received is optional, and only cash's. */
const paymentFields = (currency: Invoice['currency']) =>
  z
    .object({ amount: typedAmount(currency), method: PaymentMethod, received: z.string(), receipt: z.string() })
    .transform(({ amount, method, received, receipt }, ctx) => {
      const paid = { amount, method, receipt: receipt.trim() || null }
      if (method !== 'cash' || received.trim() === '') return { ...paid, received: null }
      const handed = typedAmount(currency).safeParse(received)
      if (handed.success && handed.data >= amount) return { ...paid, received: handed.data }
      ctx.addIssue({ code: 'custom', path: ['received'], message: handed.success ? 'below' : 'not an amount' })
      return z.NEVER
    })
type PaymentInput = z.input<ReturnType<typeof paymentFields>>
type PaymentValues = z.output<ReturnType<typeof paymentFields>>

/**
 * How a try ended: recorded; a debt that changed since it was read; an earlier try that was saved though its answer
 * was lost; a colleague's change to the invoice; or less in stock than the draft it would issue sells.
 */
type Outcome = 'recorded' | 'debt-changed' | 'taken' | 'conflict' | 'short'

type TakePaymentDialogProps = {
  me: Me
  /** Null for nobody named, whose sale is the invoice. */
  clientId: string | null
  /** The visit's or the sale's invoice, draft or issued, which the payment settles first; none from the client's page. */
  invoice?: Invoice
  onClose: () => void
}

export function TakePaymentDialog(props: TakePaymentDialogProps) {
  const { t } = useTranslation()
  const { clientId, invoice } = props
  const debt = useQuery({ ...clientDebtQuery(props.me, clientId ?? ''), enabled: clientId !== null })
  if (clientId === null && invoice) return <PaymentForm {...props} debt={debtOfNobody(invoice)} />
  if (debt.data) return <PaymentForm {...props} debt={debt.data} />
  return (
    <Dialog open size="sm" title={t('payment.take')} onClose={props.onClose} closeLabel={t('action.close')}>
      {debt.isError ? <LoadProblem onRetry={() => void debt.refetch()} /> : <Skeleton variant="block" lines={3} />}
    </Dialog>
  )
}

/** What nobody named owes: this invoice alone, less what is held for it while it corrects another. */
const debtOfNobody = ({ id, currency, paidMinor }: Invoice): ClientDebt => ({
  unpaid: [],
  prepaymentMinor: 0,
  held: paidMinor > 0 ? [{ invoiceId: id, amountMinor: paidMinor }] : [],
  currency,
})

/** What was paid of the invoice this draft corrects. */
const heldFor = (invoice: Invoice, debt: ClientDebt) =>
  debt.held.find(({ invoiceId }) => invoiceId === invoice.id)?.amountMinor ?? 0

/**
 * What is owed, this invoice first when there is one, after what the client paid ahead has settled what it can. An
 * issued invoice's own part is the debt's, read just now, since a colleague's payment leaves the card as it was.
 */
function owedNow(invoice: Invoice | undefined, debt: ClientDebt) {
  if (!invoice) {
    const { owed } = allocatePayment(debt.prepaymentMinor, debt.unpaid)
    const allMinor = owedInAll(debt.unpaid, debt.prepaymentMinor)
    return { owed, hereMinor: Math.max(0, allMinor), allMinor }
  }
  // Issuing a correction's draft settles it with what is held for it (#63), before what they paid ahead.
  const aheadMinor = debt.prepaymentMinor + heldFor(invoice, debt)
  const read = debt.unpaid.find(({ invoiceId }) => invoiceId === invoice.id)
  const before: Owed[] = [
    {
      invoiceId: invoice.id,
      remainderMinor: invoice.status === 'draft' ? invoice.totalMinor : (read?.remainderMinor ?? 0),
    },
    ...debt.unpaid.filter(({ invoiceId }) => invoiceId !== invoice.id),
  ]
  const { owed } = allocatePayment(aheadMinor, before)
  const here = owed.find(({ invoiceId }) => invoiceId === invoice.id)?.remainderMinor ?? 0
  return { owed, hereMinor: here, allMinor: owedInAll(before, aheadMinor) }
}

function PaymentForm({ me, clientId, invoice, debt, onClose }: TakePaymentDialogProps & { debt: ClientDebt }) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  // Made once, when the dialog opens: every try sends the same id (spec 0001, "API conventions": safe retries).
  const [paymentId] = useState(uuidv7)
  const [problem, setProblem] = useState<'save' | Exclude<Outcome, 'recorded'>>()
  const { currency } = debt
  const { owed, hereMinor, allMinor } = owedNow(invoice, debt)
  const hereHeldMinor = invoice ? heldFor(invoice, debt) : 0
  const aheadMinor = debt.prepaymentMinor + hereHeldMinor
  const money = (minor: number) => formatMinorUnits(minor, currency)
  const typed = (minor: number) => (minor > 0 ? formatMinorUnitsPlain(minor, currency, i18n.language) : '')
  const { control, handleSubmit, setValue, formState } = useForm<PaymentInput, unknown, PaymentValues>({
    resolver: zodResolver(paymentFields(currency)),
    mode: 'onTouched',
    defaultValues: { amount: typed(hereMinor), method: 'cash', received: '', receipt: '' },
  })
  // Read on every render, so it is kept up to date (React Hook Form's proxy).
  const { dirtyFields } = formState
  const values = useWatch({ control })
  const amountMinor = Math.max(0, parseMinorUnits(values.amount ?? '', currency) ?? 0)
  const receivedMinor = parseMinorUnits(values.received ?? '', currency)
  const { allocations, leftMinor } = allocatePayment(amountMinor, owed)
  const earlierMinor = invoice
    ? allocations.reduce((sum, item) => sum + (item.invoiceId === invoice.id ? 0 : item.amountMinor), 0)
    : 0

  /** What is owed now, and the invoice, as they stand after someone else's change; an amount typed in stays. */
  const readAgain = async () => {
    const stored = invoice && (await queryClient.fetchQuery({ ...shownInvoiceQuery(me, invoice), staleTime: 0 }))
    const now = clientId ? await queryClient.fetchQuery(clientDebtQuery(me, clientId)) : stored && debtOfNobody(stored)
    if (now && !dirtyFields.amount) setValue('amount', typed(owedNow(stored ?? undefined, now).hereMinor))
  }

  /** Their account, and what else shows the invoice, are asked again. */
  const refreshRest = () => {
    if (invoice) refreshAround(queryClient, me, invoice)
    else if (clientId) void queryClient.invalidateQueries({ queryKey: clientAccountQuery(me, clientId).queryKey })
  }

  /** Closed after a try with no answer, which may have been saved: the page shows what the API holds. */
  const close = () => {
    if (problem !== undefined) {
      if (invoice) void queryClient.invalidateQueries({ queryKey: shownInvoiceQuery(me, invoice).queryKey })
      refreshRest()
    }
    onClose()
  }

  /** Send the payment, of the invoice or of the client; what it answers takes its place on the page. */
  const send = async (body: NewPayment) => {
    const { header } = practiceParams(me)
    if (!invoice) {
      if (!clientId) throw new Error('a payment of nobody, for nothing')
      const answer = await api.PUT('/api/p/{practiceId}/clients/{clientId}/payments/{paymentId}', {
        params: { header, path: { practiceId: me.practice.id, clientId, paymentId } },
        body,
      })
      if (answer.data) queryClient.setQueryData(clientAccountQuery(me, clientId).queryKey, answer.data)
      return answer
    }
    const answer = await api.PUT('/api/p/{practiceId}/invoices/{invoiceId}/payments/{paymentId}', {
      params: {
        header: { ...header, 'if-match': versionTag(invoice.version) },
        path: { practiceId: me.practice.id, invoiceId: invoice.id, paymentId },
      },
      body,
    })
    if (answer.data) queryClient.setQueryData(shownInvoiceQuery(me, invoice).queryKey, answer.data)
    return answer
  }

  const record = useMutation({
    mutationFn: async ({ amount, method, received, receipt }: PaymentValues): Promise<Outcome> => {
      const { response, error } = await send({
        amountMinor: amount,
        method,
        receivedMinor: received,
        owedMinor: allMinor,
        fiscalReceiptNumber: receipt,
      })
      if (response.ok) return 'recorded'
      if (response.status === 412) return 'conflict'
      const [refusal] = refusalsOf(error)
      if (refusal?.path[0] === 'owedMinor') return 'debt-changed'
      if (refusal?.path[0] === 'paymentId') return 'taken'
      if (refusal?.code === 'more_than_on_hand') return 'short'
      throw new Error(`take payment answered ${response.status}`)
    },
    onSuccess: async (outcome) => {
      if (outcome === 'conflict' || outcome === 'taken') return setProblem(outcome)
      if (outcome === 'short') {
        await readAgain()
        refreshRest()
        return setProblem(outcome)
      }
      if (outcome === 'debt-changed') {
        await readAgain()
        return setProblem('debt-changed')
      }
      toast({ id: 'payment', title: t('toast.payment.recorded'), status: 'success' })
      refreshRest()
      onClose()
    },
    onError: () => setProblem('save'),
  })

  /** After a 412: the invoice as it now stands, and the problem gone. */
  const reload = async () => {
    await readAgain()
    setProblem(undefined)
  }

  return (
    <Dialog
      open
      size="sm"
      title={t('payment.take')}
      onClose={close}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={close}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={record.isPending}>
            {t('payment.record')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        style={stacked}
        onSubmit={handleSubmit((payment) => {
          setProblem(undefined)
          record.mutate(payment)
        })}
      >
        {problem === 'conflict' ? (
          <Banner
            status="danger"
            title={t('error.conflict.title')}
            action={{ label: t('error.conflict.button'), onClick: () => void reload() }}
          >
            {t('error.conflict.body')}
          </Banner>
        ) : problem === 'debt-changed' ? (
          <Banner status="danger" title={t('error.debtChanged.title')}>
            {t('error.debtChanged.body')}
          </Banner>
        ) : problem === 'short' ? (
          <Banner status="danger" title={t('error.notEnough.title')}>
            {t('error.notEnough.body')}
          </Banner>
        ) : problem === 'taken' ? (
          <Banner
            status="warning"
            title={t('error.paymentTaken.title')}
            action={{ label: t('error.conflict.button'), onClick: close }}
          >
            {t('error.paymentTaken.body')}
          </Banner>
        ) : problem === 'save' ? (
          <Banner status="danger" title={t('error.save.title')}>
            {t('error.save.body')}
          </Banner>
        ) : null}
        {clientId === null ? (
          // All of it or nothing: there is no amount to type.
          <p className="h3">{t('balance.due', { amount: money(hereMinor) })}</p>
        ) : (
          <Controller
            control={control}
            name="amount"
            render={({ field, fieldState }) => (
              <TextField
                label={t('payment.amount')}
                required
                inputMode="decimal"
                name={field.name}
                value={field.value}
                onChange={field.onChange}
                onBlur={field.onBlur}
                hint={t('balance.due', { amount: money(hereMinor) })}
                error={
                  !fieldState.error
                    ? undefined
                    : fieldState.error.type === 'too_small'
                      ? t('field.amountPositive')
                      : fieldState.error.type === 'too_big'
                        ? t('field.amountMax', { amount: money(PAYMENT_MAX_MINOR) })
                        : t('field.amount')
                }
              />
            )}
          />
        )}
        {allMinor > hereMinor ? (
          <div>
            <p>{t('payment.earlier', { amount: money(allMinor - hereMinor) })}</p>
            <Button size="sm" onClick={() => setValue('amount', typed(allMinor), { shouldValidate: true })}>
              {t('payment.all', { amount: money(allMinor) })}
            </Button>
          </div>
        ) : null}
        <div role="status">
          {debt.prepaymentMinor > 0 ? <p>{t('balance.prepayment', { amount: money(debt.prepaymentMinor) })}</p> : null}
          {hereHeldMinor > 0 ? <p>{t('balance.held', { amount: money(hereHeldMinor) })}</p> : null}
          {invoice?.status === 'draft' && hereMinor === 0 && aheadMinor > 0 ? <p>{t('payment.covered')}</p> : null}
          {earlierMinor > 0 ? <p>{t('payment.toEarlier', { amount: money(earlierMinor) })}</p> : null}
          {leftMinor > 0 ? <p>{t('payment.toPrepayment', { amount: money(leftMinor) })}</p> : null}
        </div>
        <Controller
          control={control}
          name="method"
          render={({ field }) => (
            <RadioGroup
              label={t('payment.method')}
              orientation="horizontal"
              name={field.name}
              value={field.value}
              onChange={field.onChange}
              options={PAYMENT_METHODS.map((method) => ({ value: method, label: t(`payment.${method}`) }))}
            />
          )}
        />
        {values.method === 'cash' ? (
          <Controller
            control={control}
            name="received"
            render={({ field, fieldState }) => (
              <TextField
                label={t('payment.received')}
                inputMode="decimal"
                name={field.name}
                value={field.value}
                onChange={field.onChange}
                onBlur={field.onBlur}
                hint={
                  receivedMinor !== null && amountMinor > 0 && receivedMinor >= amountMinor
                    ? t('payment.change', { amount: money(receivedMinor - amountMinor) })
                    : undefined
                }
                error={
                  !fieldState.error
                    ? undefined
                    : fieldState.error.message === 'below'
                      ? t('field.receivedMin', { amount: money(amountMinor) })
                      : t('field.amount')
                }
              />
            )}
          />
        ) : null}
        <Controller
          control={control}
          name="receipt"
          render={({ field }) => (
            <TextField
              label={t('receipt.number')}
              maxLength={FiscalReceiptNumber.maxLength ?? undefined}
              autoComplete="off"
              name={field.name}
              value={field.value}
              onChange={field.onChange}
              onBlur={field.onBlur}
            />
          )}
        />
      </form>
    </Dialog>
  )
}
