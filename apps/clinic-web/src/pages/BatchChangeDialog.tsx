import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  type Me,
  NewTransfer,
  NewWriteOff,
  type ProductStock,
  STOCK_REASON_MAX,
  type StockChangeRefusal,
} from '@vetora/contracts'
import { Banner, Button, Dialog, formatDate, Select, TextField, toast } from '@vetora/ui'
import { useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { refusalsOf } from '../api/refusals'
import { productStockQuery, stockKey, stockPlacesQuery } from '../api/stock'
import { uuidv7 } from '../ids'
import { amountIn, unitAfter } from '../units'
import { stacked } from './stacked'
import { typedNumber } from './typed-number'

/**
 * Part of a batch moved to another place or written off (#71; spec #68, stories 9 and 10). It keeps the batch as it was
 * when the dialog opened, and its id was made then too, so a try whose answer was lost is sent again safely. When the
 * batch has gone down since, the quantity is measured against what it holds now.
 */

type Batch = ProductStock['batches'][number]
export type BatchChange = 'move' | 'writeOff'

const doneWords = { move: 'toast.stock.moved', writeOff: 'toast.stock.writtenOff' } as const

/** Why a place is refused, by the code of the 409. */
const placeRefusals = {
  no_place: 'field.place',
  same_place: 'field.place',
  quarantined: 'field.batchSetAside',
  expiry_differs: 'field.expiryDiffers',
} as const satisfies Record<Exclude<StockChangeRefusal, 'more_than_on_hand'>, string>
const isPlaceRefusal = (code: string | undefined): code is keyof typeof placeRefusals =>
  code !== undefined && code in placeRefusals

const quantity = typedNumber.pipe(NewTransfer.shape.quantity)
/** Each change asks for one thing beside the quantity; the other's field is not there, and stays empty. */
const changeFields = {
  move: z.object({ quantity, placeId: NewTransfer.shape.placeId, reason: z.string() }),
  writeOff: z.object({ quantity, placeId: z.string(), reason: NewWriteOff.shape.reason }),
}
type Fields = (typeof changeFields)[BatchChange]

type BatchChangeDialogProps = {
  me: Me
  change: BatchChange
  product: ProductStock['product']
  /** The batch as the page showed it when the dialog was opened. */
  batch: Batch
  onClose: () => void
}

export function BatchChangeDialog({ me, change, product, batch, onClose }: BatchChangeDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const [id] = useState(uuidv7)
  const [onHand, setOnHand] = useState(batch.onHand)
  const [problem, setProblem] = useState<'save' | 'taken'>()
  const places = useQuery({ ...stockPlacesQuery(me), enabled: change === 'move' })
  const others = places.data?.filter((place) => place.id !== batch.place.id)
  const { control, handleSubmit, setError, formState } = useForm<z.input<Fields>, unknown, z.output<Fields>>({
    resolver: zodResolver(changeFields[change]),
    mode: 'onTouched',
    defaultValues: { quantity: '', placeId: '', reason: '' },
  })

  const send = ({ quantity, placeId, reason }: z.output<Fields>) => {
    const { header } = practiceParams(me)
    const path = { practiceId: me.practice.id, lotId: batch.id }
    return change === 'move'
      ? api.PUT('/api/p/{practiceId}/stock/lots/{lotId}/transfers/{transferId}', {
          params: { header, path: { ...path, transferId: id } },
          body: { quantity, placeId },
        })
      : api.PUT('/api/p/{practiceId}/stock/lots/{lotId}/write-offs/{movementId}', {
          params: { header, path: { ...path, movementId: id } },
          body: { quantity, reason },
        })
  }

  const save = handleSubmit(async (values) => {
    setProblem(undefined)
    if (values.quantity > onHand) return setError('quantity', { type: 'onHand' }, { shouldFocus: true })
    try {
      const { data, error } = await send(values)
      if (data) {
        void queryClient.invalidateQueries({ queryKey: stockKey(me) })
        toast({ title: t(doneWords[change]), status: 'success' })
        return onClose()
      }
      const [refusal] = refusalsOf(error)
      if (refusal?.code === 'more_than_on_hand') {
        const { batches } = await queryClient.fetchQuery(productStockQuery(me, product.id))
        setOnHand(batches.find((now) => now.id === batch.id)?.onHand ?? 0)
        setError('quantity', { type: 'onHand' }, { shouldFocus: true })
      } else if (isPlaceRefusal(refusal?.code)) {
        void places.refetch()
        setError('placeId', { type: 'refused', message: refusal.code }, { shouldFocus: true })
      } else {
        setProblem(refusal?.code === 'taken' ? 'taken' : 'save')
      }
    } catch {
      setProblem('save')
    }
  })
  /** Closed after a try with no answer, which may have been saved: the page reads what there is. */
  const close = () => {
    if (problem) void queryClient.invalidateQueries({ queryKey: stockKey(me) })
    onClose()
  }

  const nowhere = others?.length === 0
  return (
    <Dialog
      open
      size="sm"
      title={`${t(`stock.${change}`)}: ${batch.number}`}
      onClose={close}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={close}>{t('action.cancel')}</Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            loading={formState.isSubmitting}
            disabled={nowhere || problem === 'taken'}
          >
            {t(`stock.${change}`)}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate style={stacked} onSubmit={save}>
        {problem ? (
          <Banner status="danger" title={problem === 'taken' ? t('error.stockTaken.title') : t('error.save.title')}>
            {problem === 'taken' ? t('error.stockTaken.body') : t('error.save.body')}
          </Banner>
        ) : null}
        {places.isError ? (
          <Banner
            status="danger"
            title={t('error.load.title')}
            action={{ label: t('error.load.button'), onClick: () => void places.refetch() }}
          />
        ) : null}
        {nowhere ? <Banner status="info" title={t('empty.stock.otherPlaces.title')} /> : null}
        <p>{[batch.place.name, t('batch.expiry', { date: formatDate(batch.expiryOn) })].join(' · ')}</p>
        <Controller
          control={control}
          name="quantity"
          render={({ field, fieldState }) => (
            <TextField
              label={t('prescription.quantity')}
              required
              inputMode="decimal"
              autoComplete="off"
              {...field}
              suffix={unitAfter(t, field.value, product.unit)}
              hint={t('batch.onHand', { amount: amountIn(t, onHand, product.unit) })}
              error={
                !fieldState.error
                  ? undefined
                  : ['onHand', 'too_big'].includes(fieldState.error.type)
                    ? t('field.quantityOnHand', { amount: amountIn(t, onHand, product.unit) })
                    : t('field.quantity')
              }
            />
          )}
        />
        {change === 'move' ? (
          <Controller
            control={control}
            name="placeId"
            render={({ field, fieldState }) => (
              <Select
                label={t('stock.moveTo')}
                required
                placeholder={t('action.select')}
                name={field.name}
                value={field.value}
                onChange={(event) => field.onChange(event.target.value)}
                onBlur={field.onBlur}
                options={(others ?? []).map(({ id: value, name, here, location }) => ({
                  value,
                  label: here ? name : `${location.name} · ${name}`,
                }))}
                error={
                  fieldState.error &&
                  t(isPlaceRefusal(fieldState.error.message) ? placeRefusals[fieldState.error.message] : 'field.place')
                }
              />
            )}
          />
        ) : (
          <Controller
            control={control}
            name="reason"
            render={({ field, fieldState }) => (
              <TextField
                label={t('stock.reason')}
                required
                maxLength={STOCK_REASON_MAX}
                autoComplete="off"
                {...field}
                hint={t('stock.reasonHint')}
                error={fieldState.error ? t('field.reason') : undefined}
              />
            )}
          />
        )}
      </form>
    </Dialog>
  )
}
