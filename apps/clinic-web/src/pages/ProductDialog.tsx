import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  DELIVERY_CURRENCY,
  type ListedProducts,
  type Me,
  ProductChange,
  ProductKind,
  STOCK_UNITS,
  StockUnit,
} from '@vetora/contracts'
import { Banner, FormSection, formatMinorUnitsPlain, Select, Switch, TextField } from '@vetora/ui'
import { type Control, Controller, useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { against } from '../api/patients'
import { practiceParams } from '../api/practice'
import { productsQuery } from '../api/prescriptions'
import { listedProductsQuery } from '../api/settings'
import { stockKey } from '../api/stock'
import { nameOf } from '../products'
import { unitAfter } from '../units'
import { ListedDialog, OnListField, useListedEntry } from './listed-dialog'
import { NamesFields, namesTyped, typedNames } from './listed-names'
import type { ListedProduct } from './ProductsPage'
import { DosesFields, doseTyped, typedDoses } from './product-doses'
import { speciesQuery } from './registration-fields'
import { typedMoney } from './typed-amount'
import { asTyped, numberOrBlank } from './typed-number'
import { substanceUnits, typedUnit } from './typed-unit'

const currency = DELIVERY_CURRENCY
const { packSize, priceMinor, minStock, concentration } = ProductChange.shape
/** What the form holds, in the contract's own shape, each number as it is typed. */
const Fields = z.object({
  names: typedNames,
  kind: ProductKind,
  stockUnit: StockUnit,
  packSize: numberOrBlank(packSize.unwrap()),
  strength: z
    .string()
    .trim()
    .max(200)
    .transform((text) => text || null),
  // The amount and its unit go together, or neither.
  concentration: z
    .object({ amount: numberOrBlank(concentration.unwrap().shape.amount), unit: typedUnit })
    .refine(({ amount, unit }) => amount === null || unit !== null, { path: ['unit'] })
    .refine(({ amount, unit }) => unit === null || amount !== null, { path: ['amount'] })
    .transform(({ amount, unit }) => (amount === null || unit === null ? null : { amount, unit })),
  isControlled: z.boolean(),
  requiresPrescription: z.boolean(),
  priceMinor: typedMoney(currency).pipe(priceMinor),
  minStock: numberOrBlank(minStock.unwrap()),
  doses: typedDoses,
  active: z.boolean(),
})
type Values = z.output<typeof Fields>
export type ProductTyped = Omit<z.input<typeof Fields>, 'stockUnit'> & { stockUnit: StockUnit | '' }
export type ProductControl = Control<ProductTyped, unknown, Values>

const typedOf = (product: ListedProduct | null): ProductTyped => ({
  names: namesTyped(product?.names),
  kind: product?.kind ?? 'drug',
  stockUnit: product?.stockUnit ?? '',
  packSize: asTyped(product?.packSize),
  strength: product?.strength ?? '',
  concentration: { amount: asTyped(product?.concentration?.amount), unit: product?.concentration?.unit ?? '' },
  isControlled: product?.isControlled ?? false,
  requiresPrescription: product?.requiresPrescription ?? false,
  priceMinor: product ? formatMinorUnitsPlain(product.priceMinor, currency) : '',
  minStock: asTyped(product?.minStock),
  doses: product?.doses.map(doseTyped) ?? [],
  active: product?.active ?? true,
})

type ProductDialogProps = {
  me: Me
  /** The product to change; null for a new one. */
  product: ListedProduct | null
  onClose: () => void
}

/**
 * A product: what it is and what it is counted in, its price and its minimum, and as a medication its concentration and
 * its doses (#106). Once it has stock or prescriptions, its unit and whether it is controlled stay as they are.
 */
export function ProductDialog({ me, product, onClose }: ProductDialogProps) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const species = useQuery(speciesQuery(me))
  const form = useForm<ProductTyped, unknown, Values>({
    resolver: zodResolver(Fields as z.ZodType<Values, ProductTyped>),
    mode: 'onTouched',
    defaultValues: typedOf(product),
  })
  const { control } = form
  const query = listedProductsQuery(me)
  const entry = useListedEntry<ListedProducts, ProductTyped>({
    id: product?.id,
    form,
    onAnswer: (answer) => {
      queryClient.setQueryData(query.queryKey, answer)
      // Its name, unit and doses are what the visit page and the stock show of it.
      for (const queryKey of [productsQuery(me).queryKey, stockKey(me), ['dose-basis', me.practice.id]]) {
        void queryClient.invalidateQueries({ queryKey })
      }
    },
    onReload: () => void queryClient.invalidateQueries({ queryKey: query.queryKey }),
    onClose,
    saved: t('toast.priceList.product'),
  })
  const path = { practiceId: me.practice.id, productId: entry.id }
  const save = form.handleSubmit(({ active, ...body }) =>
    entry.send(() =>
      product
        ? api.PUT('/api/p/{practiceId}/price-list/products/{productId}/details', {
            params: { path, header: against(me, product.version) },
            body: { ...body, active },
          })
        : api.PUT('/api/p/{practiceId}/price-list/products/{productId}', {
            params: { ...practiceParams(me), path },
            body,
          }),
    ),
  )
  const { kind, stockUnit, isControlled, requiresPrescription, concentration, doses } = useWatch({ control })
  const unitOf = (typed: string) => (stockUnit ? unitAfter(t, typed, stockUnit) : undefined)
  const inUse = product?.inUse ?? false
  // What only a medication has is asked of one alone, and shown of any product that has it all the same.
  const medicine =
    kind === 'drug' || requiresPrescription || concentration?.amount || concentration?.unit || doses?.length
  return (
    <ListedDialog
      title={product ? nameOf(product, i18n.language) : t('priceList.addProduct')}
      entry={entry}
      dirty={form.formState.isDirty}
      onSubmit={save}
      onClose={onClose}
    >
      {inUse ? <Banner status="info" title={t('priceList.fixed')} /> : null}
      <NamesFields control={control} />
      <FormSection title={t('priceList.about')}>
        <Controller
          control={control}
          name="kind"
          render={({ field }) => (
            <Select
              label={t('priceList.kind')}
              required
              options={ProductKind.options.map((value) => ({ value, label: t(`priceList.kinds.${value}`) }))}
              {...field}
            />
          )}
        />
        <Controller
          control={control}
          name="stockUnit"
          render={({ field, fieldState }) => (
            <Select
              label={t('priceList.stockUnit')}
              required
              disabled={inUse}
              placeholder={t('action.select')}
              hint={t('priceList.stockUnitHint')}
              options={STOCK_UNITS.map((value) => ({ value, label: t(`priceList.units.${value}`) }))}
              {...field}
              error={fieldState.error && t('field.stockUnit')}
            />
          )}
        />
        <ProductText
          control={control}
          name="strength"
          label={t('priceList.strength')}
          error={t('field.strength')}
          hint={t('priceList.strengthHint')}
        />
        <ProductText
          control={control}
          name="packSize"
          label={t('priceList.packSize')}
          error={t('field.above0')}
          suffix={unitOf}
          numeric
        />
      </FormSection>
      <FormSection title={t('priceList.selling')}>
        <ProductText
          control={control}
          name="priceMinor"
          label={t('priceList.unitPrice')}
          error={t('field.price')}
          required
          numeric
          hint={product ? t('priceList.priceHint') : undefined}
        />
        <ProductText
          control={control}
          name="minStock"
          label={t('stock.minimum')}
          error={t('field.minStock')}
          suffix={unitOf}
          numeric
          hint={t('priceList.minStockHint')}
        />
        {product ? <OnListField control={control} name="active" /> : null}
      </FormSection>
      {medicine ? (
        <>
          <FormSection title={t('priceList.medicine')}>
            <ProductText
              control={control}
              name="concentration.amount"
              label={t('priceList.concentration')}
              error={t('field.above0')}
              numeric
              hint={t('priceList.concentrationHint')}
            />
            <Controller
              control={control}
              name="concentration.unit"
              render={({ field, fieldState }) => (
                <Select
                  label={t('priceList.substanceUnit')}
                  options={[{ value: '', label: '—' }, ...substanceUnits(t)]}
                  {...field}
                  error={fieldState.error && t('field.substanceUnit')}
                />
              )}
            />
            <Controller
              control={control}
              name="isControlled"
              render={({ field }) => (
                <Switch
                  label={t('controlled.drug')}
                  hint={t('priceList.controlledHint')}
                  name={field.name}
                  disabled={inUse}
                  checked={field.value}
                  onChange={(event) => {
                    field.onChange(event.target.checked)
                    if (event.target.checked) form.setValue('requiresPrescription', true)
                  }}
                />
              )}
            />
            <Controller
              control={control}
              name="requiresPrescription"
              render={({ field }) => (
                <Switch
                  label={t('priceList.requiresPrescription')}
                  name={field.name}
                  // A controlled one always does (RX-4).
                  disabled={isControlled}
                  checked={field.value}
                  onChange={(event) => field.onChange(event.target.checked)}
                />
              )}
            />
          </FormSection>
          <DosesFields control={control} species={species} />
        </>
      ) : null}
    </ListedDialog>
  )
}

type ProductTextProps = {
  control: ProductControl
  name: 'strength' | 'packSize' | 'priceMinor' | 'minStock' | 'concentration.amount'
  label: string
  error: string
  required?: boolean
  numeric?: boolean
  /** The unit after what is typed. */
  suffix?: (typed: string) => string | undefined
  hint?: string
}

function ProductText({ control, name, label, error, required, numeric, suffix, hint }: ProductTextProps) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <TextField
          label={label}
          required={required}
          inputMode={numeric ? 'decimal' : undefined}
          autoComplete="off"
          hint={hint}
          suffix={suffix?.(field.value)}
          {...field}
          error={fieldState.error && error}
        />
      )}
    />
  )
}
