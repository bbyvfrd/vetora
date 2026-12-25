import { zodResolver } from '@hookform/resolvers/zod'
import {
  type DoseCalculation,
  DosePerKg,
  Frequency,
  type LineChange,
  LineDirections,
  MEDICINE_ROUTES,
  type Me,
  MedicineRoute,
  type StockUnit,
  suggestedQuantity,
} from '@vetora/contracts'
import { Button, parseNumber, RadioGroup, Select, TextField } from '@vetora/ui'
import { useCallback, useEffect, useId, useRef } from 'react'
import { Controller, type Resolver, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { exactNumber, unitAfter } from '../units'
import { DoseNotices, DosePerKgField, useDoseCalculator } from './DoseCalculator'

/**
 * One line of a draft prescription, being written or changed (#43; spec #41, "Prescription behaviour"; stories 27 to
 * 31): the dose in the product's stock unit, the route, how often and for how many days, the quantity, a note, and
 * whether the clinic supplies it. The quantity follows the dose, the frequency and the days (`suggestedQuantity`)
 * until the vet types their own. A medicine given once asks for no days. The dose calculator (#44,
 * `DoseCalculator.tsx`) fills the dose the same way.
 */

/** What the line is of: the product's name as shown, its unit and, when it is sold in packs, the size of one. */
export type LineProduct = { id: string; name: string; unit: StockUnit; packSize: number | null }

const shape = LineDirections.shape

/** A typed number, read as the language writes it and held to the contract's own bounds. */
const typedNumber = z.string().transform((text, ctx) => {
  const value = parseNumber(text)
  if (value === null) {
    ctx.addIssue({ code: 'custom', message: 'not a number' })
    return z.NEVER
  }
  return value
})

/** The form's fields; the days are asked only of a medicine given more than once. */
const lineFields = (once: boolean) =>
  z.object({
    /** Blank: the dose is typed without the calculator. */
    perKg: z.union([
      z
        .string()
        .regex(/^\s*$/)
        .transform(() => null),
      typedNumber.pipe(DosePerKg.shape.perKg),
    ]),
    dose: typedNumber.pipe(shape.dose),
    route: MedicineRoute,
    frequency: Frequency,
    days: once ? z.string().transform(() => null) : typedNumber.pipe(shape.days.unwrap()),
    quantity: typedNumber.pipe(shape.quantity),
    note: shape.note,
    supply: z.enum(['clinic', 'pharmacy']),
  })
type LineInput = z.input<ReturnType<typeof lineFields>>
type LineValues = z.output<ReturnType<typeof lineFields>>

const resolver: Resolver<LineInput, unknown, LineValues> = (values, context, options) =>
  zodResolver(lineFields(values.frequency === 'once'))(values, context, options)

type PrescriptionLineFormProps = {
  me: Me
  visitId: string
  product: LineProduct
  /** The line as it stands, when one is changed; left out for a new one. */
  line?: LineDirectionsRead
  saving: boolean
  /** What is typed cannot be sent until the page is refreshed. */
  blocked: boolean
  onSave: (directions: LineChange) => void
  onCancel: () => void
}

/** A line's directions as they are read, where the table lets some be missing. */
type LineDirectionsRead = {
  [Key in keyof LineDirections]: Key extends 'dose' | 'route' | 'frequency' | 'days'
    ? LineDirections[Key] | null
    : LineDirections[Key]
} & { calculation: DoseCalculation | null }

const asTyped = (value: number | null | undefined) => (value == null ? '' : exactNumber(value))

export function PrescriptionLineForm({
  me,
  visitId,
  product,
  line,
  saving,
  blocked,
  onSave,
  onCancel,
}: PrescriptionLineFormProps) {
  const { t } = useTranslation()
  const headingId = useId()
  const formRef = useRef<HTMLFormElement>(null)
  const { control, handleSubmit, getValues, setValue, watch } = useForm<LineInput, unknown, LineValues>({
    resolver,
    mode: 'onTouched',
    defaultValues: {
      perKg: asTyped(line?.calculation?.perKg),
      dose: asTyped(line?.dose),
      route: line?.route ?? undefined,
      frequency: line?.frequency ?? undefined,
      days: asTyped(line?.days),
      quantity: asTyped(line?.quantity),
      note: line?.note ?? '',
      supply: line?.suppliedByClinic === false ? 'pharmacy' : 'clinic',
    },
  })
  const once = watch('frequency') === 'once'

  /** The quantity the fields as typed suggest, or undefined until they are enough. */
  const suggestion = useCallback((): number | undefined => {
    const { dose, frequency, days } = getValues()
    const read = lineFields(frequency === 'once').pick({ dose: true, frequency: true, days: true })
    const typed = read.safeParse({ dose, frequency, days })
    if (!typed.success) return undefined
    return suggestedQuantity({ ...typed.data, days: typed.data.days ?? 1, packSize: product.packSize })
  }, [getValues, product.packSize])
  /** The quantity last suggested: while the field still holds it (or nothing), a new suggestion takes its place. */
  const suggested = useRef(asTyped(suggestion()))
  const suggest = useCallback(() => {
    const typed = getValues('quantity')
    if (typed.trim() !== '' && typed !== suggested.current) return
    const next = suggestion()
    // Half typed, the fields suggest nothing, and the field keeps what it had.
    if (next === undefined) return
    suggested.current = asTyped(next)
    setValue('quantity', suggested.current, { shouldValidate: true })
  }, [getValues, setValue, suggestion])

  const calculator = useDoseCalculator({
    me,
    visitId,
    product,
    route: watch('route'),
    typed: watch('perKg'),
    dose: watch('dose'),
    stored: line?.calculation ?? null,
    changing: line !== undefined,
  })
  // As the quantity: the usual dose per kg and the dose worked out are taken until the vet types their own.
  const { start, offered, keepUnit } = calculator
  const started = useRef('')
  useEffect(() => {
    const typed = getValues('perKg')
    if (start === undefined || (typed.trim() !== '' && typed !== started.current)) return
    started.current = asTyped(start?.usualPerKg)
    keepUnit(start?.unit)
    setValue('perKg', started.current)
  }, [start, keepUnit, getValues, setValue])
  const offeredBefore = useRef(asTyped(line?.dose))
  useEffect(() => {
    const typed = getValues('dose')
    if (offered === undefined || (typed.trim() !== '' && typed !== offeredBefore.current)) return
    // With none to offer, the one offered before goes: it came from another dose per kg.
    offeredBefore.current = asTyped(offered)
    if (offeredBefore.current === typed) return
    setValue('dose', offeredBefore.current, { shouldValidate: offered !== null })
    suggest()
  }, [offered, getValues, setValue, suggest])

  // Opened from the search or a line's Edit: the focus goes to the first thing to type.
  useEffect(() => {
    formRef.current?.querySelector<HTMLInputElement>('input[name="dose"]')?.focus()
  }, [])

  return (
    <form
      ref={formRef}
      noValidate
      aria-labelledby={headingId}
      // Layout glue: the padding of the search the form takes the place of, and as many columns as fit.
      style={{ padding: '0 var(--space-4) var(--space-4)', display: 'grid', gap: 'var(--space-4)' }}
      onSubmit={handleSubmit(({ supply, perKg: _, ...directions }) =>
        onSave({ ...directions, suppliedByClinic: supply === 'clinic', calculation: calculator.calculation }),
      )}
    >
      <h3 id={headingId} className="body-strong" style={{ margin: 0 }}>
        {product.name}
      </h3>
      <DoseNotices calculator={calculator} timeZone={me.practice.timeZone} />
      <Controller
        control={control}
        name="perKg"
        render={({ field, fieldState }) => (
          <DosePerKgField
            calculator={calculator}
            stockUnit={product.unit}
            timeZone={me.practice.timeZone}
            name={field.name}
            value={field.value}
            onChange={field.onChange}
            onBlur={field.onBlur}
            invalid={fieldState.error !== undefined}
          />
        )}
      />
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          alignItems: 'start',
          gap: 'var(--space-4)',
        }}
      >
        <Controller
          control={control}
          name="dose"
          render={({ field, fieldState }) => (
            <TextField
              label={t('prescription.dose')}
              required
              inputMode="decimal"
              autoComplete="off"
              suffix={unitAfter(t, field.value, product.unit)}
              name={field.name}
              value={field.value}
              onChange={(event) => {
                field.onChange(event)
                suggest()
              }}
              onBlur={field.onBlur}
              error={fieldState.error ? t('field.dose') : undefined}
            />
          )}
        />
        <Controller
          control={control}
          name="route"
          render={({ field, fieldState }) => (
            <Select
              label={t('prescription.route')}
              required
              placeholder={t('action.select')}
              options={MEDICINE_ROUTES.map((route) => ({ value: route, label: t(`route.${route}`) }))}
              name={field.name}
              value={field.value ?? ''}
              onChange={field.onChange}
              onBlur={field.onBlur}
              error={fieldState.error ? t('field.route') : undefined}
            />
          )}
        />
        <Controller
          control={control}
          name="frequency"
          render={({ field, fieldState }) => (
            <Select
              label={t('prescription.frequency')}
              required
              placeholder={t('action.select')}
              options={Frequency.options.map((frequency) => ({
                value: frequency,
                label: t(`frequency.${frequency}`),
              }))}
              name={field.name}
              value={field.value ?? ''}
              onChange={(event) => {
                field.onChange(event)
                suggest()
              }}
              onBlur={field.onBlur}
              error={fieldState.error ? t('field.frequency') : undefined}
            />
          )}
        />
        {once ? null : (
          <Controller
            control={control}
            name="days"
            render={({ field, fieldState }) => (
              <TextField
                label={t('prescription.days')}
                required
                inputMode="numeric"
                autoComplete="off"
                name={field.name}
                value={field.value}
                onChange={(event) => {
                  field.onChange(event)
                  suggest()
                }}
                onBlur={field.onBlur}
                error={fieldState.error ? t('field.days') : undefined}
              />
            )}
          />
        )}
        <Controller
          control={control}
          name="quantity"
          render={({ field, fieldState }) => (
            <TextField
              label={t('prescription.quantity')}
              required
              inputMode="decimal"
              autoComplete="off"
              suffix={unitAfter(t, field.value, product.unit)}
              name={field.name}
              value={field.value}
              onChange={field.onChange}
              onBlur={field.onBlur}
              error={fieldState.error ? t('field.quantity') : undefined}
            />
          )}
        />
      </div>
      <Controller
        control={control}
        name="note"
        render={({ field }) => (
          <TextField
            label={t('prescription.note')}
            autoComplete="off"
            maxLength={shape.note.maxLength ?? undefined}
            name={field.name}
            value={field.value}
            onChange={field.onChange}
            onBlur={field.onBlur}
          />
        )}
      />
      <Controller
        control={control}
        name="supply"
        render={({ field }) => (
          <RadioGroup
            label={t('prescription.supply')}
            orientation="horizontal"
            value={field.value}
            onChange={field.onChange}
            options={[
              { value: 'clinic', label: t('prescription.suppliedBy.clinic') },
              { value: 'pharmacy', label: t('prescription.suppliedBy.pharmacy') },
            ]}
          />
        )}
      />
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
        {/* The field left on the way here is not checked: its error would move the button from under the pointer. */}
        <Button onMouseDown={(event) => event.preventDefault()} onClick={onCancel}>
          {t('action.cancel')}
        </Button>
        <Button type="submit" loading={saving} disabled={blocked}>
          {t(line ? 'action.save' : 'action.add')}
        </Button>
      </div>
    </form>
  )
}
