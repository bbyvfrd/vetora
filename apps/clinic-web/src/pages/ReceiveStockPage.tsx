import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  DELIVERED_MAX,
  DELIVERY_CURRENCY,
  DELIVERY_LINES_MAX,
  DeliveryLine,
  type DeliveryLineRefusal,
  DOCUMENT_TEXT_MAX,
  type Me,
  NewDelivery,
  PAYMENT_MAX_MINOR,
  ProductKind,
  type Products,
  type StockPlaces,
} from '@vetora/contracts'
import {
  Banner,
  Button,
  Combobox,
  FormActions,
  FormSection,
  formatMinorUnits,
  formatNumber,
  PageBody,
  PageHeader,
  Select,
  Skeleton,
  TextField,
  toast,
} from '@vetora/ui'
import { type MouseEvent, useEffect, useRef, useState } from 'react'
import { type Control, Controller, type FieldError, useFieldArray, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { productsQuery } from '../api/prescriptions'
import { stockKey, stockPlacesQuery } from '../api/stock'
import { uuidv7 } from '../ids'
import { nameOf, productOptions } from '../products'
import { meQuery } from '../session'
import { practiceToday } from '../time'
import { amountIn, unitAfter } from '../units'
import { DateField } from './date-field'
import { LoadProblem } from './load-problem'
import { stacked } from './stacked'
import { typedMoney } from './typed-amount'
import { typedNumber } from './typed-number'

/**
 * Receiving stock (#70; spec #68, stories 6 to 8): the supplier's document, then a section for each batch that came,
 * added by finding its product. It is saved whole or not at all, under an id made when the page opens, so a try whose
 * answer was lost is sent again safely; what a line is refused for is said under the field it is about.
 */

type Product = Products['products'][number]
type Place = StockPlaces['places'][number]

export function ReceiveStockPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { data: me } = useSuspenseQuery(meQuery)
  const products = useQuery(productsQuery(me))
  const places = useQuery(stockPlacesQuery(me))
  const toStock = (event?: MouseEvent) => {
    event?.preventDefault()
    void navigate({ to: '/stock' })
  }
  const ready = products.data && places.data
  return (
    <>
      <PageHeader title={t('stock.receiving')} back={{ label: t('stock.title'), href: '/stock', onClick: toStock }} />
      {ready ? (
        <DeliveryForm
          me={me}
          products={products.data}
          places={places.data.filter(({ here }) => here)}
          onClose={() => toStock()}
        />
      ) : (
        <PageBody width="narrow">
          {products.isError || places.isError ? (
            <LoadProblem onRetry={() => void Promise.all([products.refetch(), places.refetch()])} />
          ) : (
            <Skeleton variant="block" lines={4} />
          )}
        </PageBody>
      )}
    </>
  )
}

const line = DeliveryLine.shape
/** Text that may be left out. */
const optionalText = z.string().transform((text) => text.trim() || null)

/** The form's fields; what they become is what the request carries. */
const deliveryFields = (today: string) =>
  z
    .object({
      placeId: NewDelivery.shape.placeId,
      supplier: optionalText.pipe(NewDelivery.shape.supplier),
      documentNumber: optionalText.pipe(NewDelivery.shape.documentNumber),
      lines: z
        .array(
          z.object({
            productId: line.productId,
            batchNumber: line.batchNumber,
            expiryOn: line.expiryOn.refine((day) => day >= today, { message: 'expired' }),
            quantity: typedNumber.pipe(line.quantity),
            costTotalMinor: optionalText.pipe(
              typedMoney(DELIVERY_CURRENCY).pipe(line.costTotalMinor.unwrap()).nullable(),
            ),
          }),
        )
        .min(1)
        .max(DELIVERY_LINES_MAX),
    })
    .refine(({ supplier, documentNumber }) => supplier !== null || documentNumber === null, {
      path: ['supplier'],
      // Said while a line is still wrong too.
      when: () => true,
    })
type DeliveryInput = z.input<ReturnType<typeof deliveryFields>>
type DeliveryValues = z.output<ReturnType<typeof deliveryFields>>

/** Why a field is refused by the API, by the code its 409 carries. */
type Refusal = DeliveryLineRefusal | 'already_received' | 'no_place'
const refusalWords = {
  already_received: 'field.documentReceived',
  no_place: 'field.place',
  unknown_product: 'field.productGone',
  expired: 'field.expired',
  expiry_differs: 'field.expiryDiffers',
  quarantined: 'field.batchSetAside',
} as const satisfies Record<Refusal, string>
const isRefusal = (code: string | undefined): code is Refusal => code !== undefined && code in refusalWords

/** The form's field a refusal is about, as the 409 names it. */
type RefusedField = 'placeId' | 'documentNumber' | `lines.${number}.${'productId' | 'expiryOn' | 'batchNumber'}`

/** How a try ended: taken in; an earlier try was saved, with something else in it; or a field is refused. */
type Outcome = 'received' | 'taken' | { field: RefusedField; code: Refusal }

type DeliveryFormProps = {
  me: Me
  products: Product[]
  /** The places of this branch, one at least. */
  places: Place[]
  onClose: () => void
}

function DeliveryForm({ me, products, places, onClose }: DeliveryFormProps) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const [receiptId] = useState(uuidv7)
  const { control, handleSubmit, setError, formState } = useForm<DeliveryInput, unknown, DeliveryValues>({
    resolver: zodResolver(deliveryFields(practiceToday(me.practice.timeZone))),
    mode: 'onTouched',
    defaultValues: { placeId: places[0]?.id ?? '', supplier: '', documentNumber: '', lines: [] },
  })
  // Kept from when it was added: one retired meanwhile leaves the list, and its line must still be there to remove.
  const [added] = useState(() => new Map<string, Product>())
  const { fields, append, remove } = useFieldArray({ control, name: 'lines' })
  const refused = (error: FieldError | undefined) =>
    isRefusal(error?.message) ? t(refusalWords[error.message]) : undefined

  const receive = useMutation({
    mutationFn: async (body: DeliveryValues): Promise<Outcome> => {
      const { response, error } = await api.PUT('/api/p/{practiceId}/stock/receipts/{receiptId}', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, receiptId } },
        body,
      })
      if (response.ok) return 'received'
      const [issue] = (error as { errors?: { path: (string | number)[]; code?: string }[] } | undefined)?.errors ?? []
      if (response.status === 409 && issue?.code === 'taken') return 'taken'
      if (response.status === 409 && isRefusal(issue?.code)) {
        return { field: issue.path.join('.') as RefusedField, code: issue.code }
      }
      throw new Error(`the delivery answered ${response.status}`)
    },
    onSuccess: (outcome) => {
      if (typeof outcome === 'object') {
        return setError(outcome.field, { type: 'refused', message: outcome.code }, { shouldFocus: true })
      }
      // Whatever was saved, now or before, the stock read earlier is not what there is.
      void queryClient.invalidateQueries({ queryKey: stockKey(me) })
      if (outcome === 'taken') return
      toast({ title: t('toast.stock.received'), status: 'success' })
      onClose()
    },
  })
  // The button was off while it was saving, and lost the focus: it has it back to try again.
  const submitRef = useRef<HTMLButtonElement>(null)
  const failed = receive.isError || receive.data === 'taken'
  useEffect(() => {
    if (failed) submitRef.current?.focus()
  }, [failed])
  const invalid = formState.submitCount > 0 && Object.keys(formState.errors).length > 0

  // The focus follows the work: to a line's first field when it is added, back to the search when one is removed.
  const searchRef = useRef<HTMLDivElement>(null)
  const removed = useRef(false)
  useEffect(() => {
    if (fields.length > 0 && !removed.current) document.getElementById(batchFieldId(fields.length - 1))?.focus()
    else if (removed.current) focusInput(searchRef.current)
    removed.current = false
  }, [fields.length])

  return (
    <>
      <PageBody width="narrow">
        <form
          id="delivery"
          noValidate
          style={stacked}
          onSubmit={handleSubmit(
            (values) => receive.mutate(values),
            // With nothing on the delivery, the field to mend is the search.
            (errors) => !errors.supplier && fields.length === 0 && focusInput(searchRef.current),
          )}
        >
          {invalid ? <Banner status="danger" title={t('form.check')} /> : null}
          {receive.data === 'taken' ? (
            <Banner
              status="warning"
              title={t('error.deliveryTaken.title')}
              action={{ label: t('stock.title'), onClick: onClose }}
            >
              {t('error.deliveryTaken.body')}
            </Banner>
          ) : null}
          {receive.isError && !invalid ? (
            <Banner status="danger" title={t('error.save.title')}>
              {t('error.save.body')}
            </Banner>
          ) : null}
          <FormSection title={t('stock.delivery')}>
            <Controller
              control={control}
              name="supplier"
              render={({ field, fieldState }) => (
                <TextField
                  label={t('stock.supplier')}
                  autoComplete="off"
                  hint={t('stock.supplierHint')}
                  maxLength={DOCUMENT_TEXT_MAX}
                  {...field}
                  error={fieldState.error ? t('field.supplier') : undefined}
                />
              )}
            />
            <Controller
              control={control}
              name="documentNumber"
              render={({ field, fieldState }) => (
                <TextField
                  label={t('stock.documentNumber')}
                  maxLength={DOCUMENT_TEXT_MAX}
                  autoComplete="off"
                  {...field}
                  error={refused(fieldState.error)}
                />
              )}
            />
            <Controller
              control={control}
              name="placeId"
              render={({ field, fieldState }) => (
                <Select
                  label={t('stock.place')}
                  name={field.name}
                  value={field.value}
                  onChange={(event) => field.onChange(event.target.value)}
                  options={places.map(({ id, name }) => ({ value: id, label: name }))}
                  error={fieldState.error ? t('field.place') : undefined}
                />
              )}
            />
          </FormSection>
          {fields.map(({ id, productId }, index) => {
            const product = added.get(productId)
            const before = fields.slice(0, index).filter((line) => line.productId === productId).length
            return product ? (
              <DeliveryLineFields
                key={id}
                control={control}
                index={index}
                product={product}
                title={nameOf(product, i18n.language) + (before > 0 ? ` · ${before + 1}` : '')}
                refused={refused}
                onRemove={() => {
                  removed.current = true
                  remove(index)
                }}
              />
            ) : null
          })}
          <div ref={searchRef}>
            <Combobox
              label={t('stock.addProduct')}
              icon="add"
              emptyText={t('empty.search.title')}
              clearLabel={t('action.clear')}
              options={productOptions(products, ProductKind.options, i18n.language)}
              value={null}
              onChange={(productId) => {
                const product = products.find((item) => item.id === productId)
                if (!product) return
                added.set(product.id, product)
                append(
                  { productId: product.id, batchNumber: '', expiryOn: '', quantity: '', costTotalMinor: '' },
                  { shouldFocus: false },
                )
              }}
              error={formState.submitCount > 0 && fields.length === 0 ? t('field.deliveryEmpty') : undefined}
              disabled={fields.length >= DELIVERY_LINES_MAX}
            />
          </div>
        </form>
      </PageBody>
      <FormActions>
        <Button onClick={onClose}>{t('action.cancel')}</Button>
        <Button ref={submitRef} variant="primary" type="submit" form="delivery" loading={receive.isPending}>
          {t('stock.receive')}
        </Button>
      </FormActions>
    </>
  )
}

/** Give the focus to the input of what holds it. */
const focusInput = (holder: HTMLElement | null) => holder?.querySelector('input')?.focus()

const batchFieldId = (index: number) => `delivery-line-${index}-batch`

type DeliveryLineFieldsProps = {
  control: Control<DeliveryInput, unknown, DeliveryValues>
  index: number
  product: Product
  /** The product's name, and which batch of it this is after the first. */
  title: string
  refused: (error: FieldError | undefined) => string | undefined
  onRemove: () => void
}

/** What came of one batch, as its pack and the supplier's document have it. */
function DeliveryLineFields({ control, index, product, title, refused, onRemove }: DeliveryLineFieldsProps) {
  const { t } = useTranslation()
  const { stockUnit, packSize } = product
  return (
    <FormSection title={title}>
      <Controller
        control={control}
        name={`lines.${index}.batchNumber`}
        render={({ field, fieldState }) => (
          <TextField
            label={t('stock.batchNumber')}
            maxLength={DOCUMENT_TEXT_MAX}
            required
            autoComplete="off"
            {...field}
            id={batchFieldId(index)}
            error={fieldState.error && (refused(fieldState.error) ?? t('field.batchNumber'))}
          />
        )}
      />
      <Controller
        control={control}
        name={`lines.${index}.expiryOn`}
        render={({ field, fieldState }) => (
          <DateField
            label={t('stock.expiry')}
            required
            hint={t('stock.expiryHint')}
            field={field}
            error={
              fieldState.error && (refused(fieldState.error) ?? t('field.date', { example: t('field.dateExample') }))
            }
          />
        )}
      />
      <Controller
        control={control}
        name={`lines.${index}.quantity`}
        render={({ field, fieldState }) => (
          <TextField
            label={t('prescription.quantity')}
            required
            inputMode="decimal"
            {...field}
            suffix={unitAfter(t, field.value, stockUnit)}
            hint={packSize === null ? undefined : t('stock.pack', { amount: amountIn(t, packSize, stockUnit) })}
            error={
              !fieldState.error
                ? undefined
                : fieldState.error.type === 'too_big'
                  ? t('field.quantityMax', { max: formatNumber(DELIVERED_MAX) })
                  : t('field.quantity')
            }
          />
        )}
      />
      <Controller
        control={control}
        name={`lines.${index}.costTotalMinor`}
        render={({ field, fieldState }) => (
          <TextField
            label={t('stock.cost')}
            inputMode="decimal"
            {...field}
            hint={t('stock.costHint')}
            error={
              !fieldState.error
                ? undefined
                : fieldState.error.type === 'too_big'
                  ? t('field.amountMax', { amount: formatMinorUnits(PAYMENT_MAX_MINOR, DELIVERY_CURRENCY) })
                  : t('field.amount')
            }
          />
        )}
      />
      <Controller
        control={control}
        name={`lines.${index}.productId`}
        render={({ field, fieldState }) => (
          <div className="vt-span-all" style={stacked}>
            {fieldState.error ? <Banner status="danger" title={t('field.productGone')} /> : null}
            <div>
              <Button
                ref={field.ref}
                size="sm"
                icon="close"
                onClick={onRemove}
                aria-label={`${t('action.remove')}: ${title}`}
              >
                {t('action.remove')}
              </Button>
            </div>
          </div>
        )}
      />
    </FormSection>
  )
}
