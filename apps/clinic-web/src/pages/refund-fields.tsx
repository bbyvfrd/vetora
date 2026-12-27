import { type Currency, NewRefund, PAYMENT_METHODS } from '@vetora/contracts'
import { formatMinorUnits, RadioGroup, TextField } from '@vetora/ui'
import type { ReactNode } from 'react'
import { type Control, Controller } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { typedAmount } from './typed-amount'

/** What every refund asks (#63, #77): how much, no more than what is left, how it goes back, and why. */

export const refundFields = (currency: Currency, leftMinor: number) =>
  z.object({
    amount: typedAmount(currency).refine((minor) => minor <= leftMinor, 'above'),
    method: NewRefund.shape.method,
    reason: NewRefund.shape.reason,
  })
export type RefundInput = z.input<ReturnType<typeof refundFields>>
export type RefundValues = z.output<ReturnType<typeof refundFields>>

type RefundFieldsProps = {
  control: Control<RefundInput, unknown, RefundValues>
  currency: Currency
  leftMinor: number
  /** Where the money comes from. */
  hint: string
  /** What the amount typed does, under it. */
  children?: ReactNode
}

export function RefundFields({ control, currency, leftMinor, hint, children }: RefundFieldsProps) {
  const { t } = useTranslation()
  return (
    <>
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
            hint={hint}
            error={
              !fieldState.error
                ? undefined
                : fieldState.error.type === 'too_small'
                  ? t('field.amountPositive')
                  : fieldState.error.message === 'above' || fieldState.error.type === 'too_big'
                    ? t('field.amountMax', { amount: formatMinorUnits(leftMinor, currency) })
                    : t('field.amount')
            }
          />
        )}
      />
      {children}
      <Controller
        control={control}
        name="method"
        render={({ field }) => (
          <RadioGroup
            label={t('refund.method')}
            orientation="horizontal"
            name={field.name}
            value={field.value}
            onChange={field.onChange}
            options={PAYMENT_METHODS.map((method) => ({ value: method, label: t(`payment.${method}`) }))}
          />
        )}
      />
      <Controller
        control={control}
        name="reason"
        render={({ field, fieldState }) => (
          <TextField
            label={t('refund.reason')}
            required
            maxLength={NewRefund.shape.reason.maxLength ?? undefined}
            name={field.name}
            value={field.value}
            onChange={field.onChange}
            onBlur={field.onBlur}
            error={fieldState.error ? t('field.reason') : undefined}
          />
        )}
      />
    </>
  )
}
