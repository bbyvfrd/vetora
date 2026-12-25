import { zodResolver } from '@hookform/resolvers/zod'
import { Discount, type Invoice } from '@vetora/contracts'
import {
  Button,
  Dialog,
  formatMinorUnits,
  formatMinorUnitsPlain,
  formatNumber,
  parseMinorUnits,
  parseNumber,
  RadioGroup,
  Select,
  TextField,
} from '@vetora/ui'
import { type ReactNode, useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { nameIn } from '../names'

/**
 * The discount dialog of a draft invoice (#60; spec #59, "Discount"): on the whole invoice or on one line, as a
 * percentage or an amount, with its reason. It opens on what stands, the whole invoice's or a line's own, which can be
 * changed or taken away. While the whole invoice has one, a line has none of its own (ADR 0012), so the choice is
 * closed and says why.
 */

/** The choice that means the whole invoice, beside the lines' ids. */
const WHOLE = 'whole'

/** Reads the typed size by its type, holding an amount to what the line or the invoice comes to. */
const discountFields = (currency: Invoice['currency'], language: string, mostMinor: number) =>
  z
    .object({ type: z.enum(['percent', 'amount']), size: z.string(), reason: z.string() })
    .transform(({ type, size, reason }, ctx): Discount => {
      const read =
        type === 'percent'
          ? { type, percent: parseNumber(size, language), reason }
          : { type, amountMinor: parseMinorUnits(size, currency), reason }
      const checked = Discount.safeParse(read)
      const above = read.type === 'amount' && (read.amountMinor ?? 0) > mostMinor
      if (checked.success && !above) return checked.data
      const wrong = new Set((checked.error?.issues ?? []).map(({ path }) => (path[0] === 'reason' ? 'reason' : 'size')))
      if (above) wrong.add('size')
      for (const field of wrong) {
        ctx.addIssue({ code: 'custom', path: [field], message: above && field === 'size' ? 'above' : 'missing' })
      }
      return z.NEVER
    })
type DiscountFields = z.input<ReturnType<typeof discountFields>>

type DiscountDialogProps = {
  /** The draft it is given on, with its lines. */
  invoice: Invoice
  onClose: () => void
  /** Give it, or take it away with null; `lineId` is null for the whole invoice. Whether it went through. */
  onGive: (lineId: string | null, discount: Discount | null) => Promise<boolean>
  /** Why the last try did not go through. */
  problem?: ReactNode
}

export function DiscountDialog({ invoice, onClose, onGive, problem }: DiscountDialogProps) {
  const { t, i18n } = useTranslation()
  const formId = useId()
  const { currency } = invoice
  /** The form on a line, or on the whole invoice: what stands there, or nothing yet. */
  const fieldsOf = (on: string): DiscountFields => {
    const { discount } = invoice.lines.find((item) => item.id === on) ?? invoice
    if (!discount) return { type: 'percent', size: '', reason: '' }
    return discount.percent === null
      ? {
          type: 'amount',
          size: formatMinorUnitsPlain(discount.amountMinor, currency, i18n.language),
          reason: discount.reason,
        }
      : { type: 'percent', size: formatNumber(discount.percent), reason: discount.reason }
  }
  const [target, setTarget] = useState(
    invoice.discount ? WHOLE : (invoice.lines.find((item) => item.discount)?.id ?? WHOLE),
  )
  const [removing, setRemoving] = useState(false)
  const line = invoice.lines.find((item) => item.id === target)
  const mostMinor = line ? line.grossMinor : invoice.subtotalMinor
  const standing = line ? line.discount : invoice.discount
  const { control, handleSubmit, formState, reset } = useForm<DiscountFields, unknown, Discount>({
    resolver: zodResolver(discountFields(currency, i18n.language, mostMinor)),
    mode: 'onTouched',
    defaultValues: fieldsOf(target),
  })
  const give = async (discount: Discount | null) => {
    if (await onGive(line?.id ?? null, discount)) onClose()
  }
  const remove = async () => {
    setRemoving(true)
    await give(null)
    setRemoving(false)
  }

  return (
    <Dialog
      open
      size="sm"
      title={t('discount.title')}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          {standing ? (
            <Button loading={removing} onClick={() => void remove()}>
              {t('discount.remove')}
            </Button>
          ) : (
            <Button onClick={onClose}>{t('action.cancel')}</Button>
          )}
          <Button variant="primary" type="submit" form={formId} loading={formState.isSubmitting}>
            {t('discount.give')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        // Layout glue: the fields stacked with the form section's gap.
        style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}
        onSubmit={handleSubmit(give)}
      >
        {problem}
        <Select
          label={t('discount.target')}
          value={target}
          disabled={invoice.discount !== null}
          hint={invoice.discount ? t('discount.wholeStands') : undefined}
          onChange={(event) => {
            setTarget(event.target.value)
            reset(fieldsOf(event.target.value))
          }}
          options={[
            { value: WHOLE, label: t('discount.whole') },
            ...invoice.lines.map((item) => ({ value: item.id, label: nameIn(item.description, i18n.language) })),
          ]}
        />
        <Controller
          control={control}
          name="type"
          render={({ field }) => (
            <>
              <RadioGroup
                label={t('discount.as')}
                orientation="horizontal"
                name={field.name}
                value={field.value}
                onChange={field.onChange}
                options={[
                  { value: 'percent', label: t('discount.percent') },
                  { value: 'amount', label: t('discount.amount') },
                ]}
              />
              <Controller
                control={control}
                name="size"
                render={({ field: size, fieldState }) => (
                  <TextField
                    label={field.value === 'percent' ? t('discount.percent') : t('payment.amount')}
                    required
                    inputMode="decimal"
                    suffix={field.value === 'percent' ? '%' : undefined}
                    name={size.name}
                    value={size.value}
                    onChange={size.onChange}
                    onBlur={size.onBlur}
                    error={
                      !fieldState.error
                        ? undefined
                        : field.value === 'percent'
                          ? t('field.percent')
                          : fieldState.error.message === 'above'
                            ? t('field.amountMax', { amount: formatMinorUnits(mostMinor, currency) })
                            : t('field.amount')
                    }
                  />
                )}
              />
            </>
          )}
        />
        <Controller
          control={control}
          name="reason"
          render={({ field, fieldState }) => (
            <TextField
              label={t('discount.reason')}
              required
              maxLength={200}
              name={field.name}
              value={field.value}
              onChange={field.onChange}
              onBlur={field.onBlur}
              error={fieldState.error ? t('field.discountReason') : undefined}
            />
          )}
        />
      </form>
    </Dialog>
  )
}
