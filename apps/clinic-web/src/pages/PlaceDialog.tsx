import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import { type Me, NewStockPlace, PLACE_NAME_MAX, STOCK_LOCATION_KINDS, type StockPlaces } from '@vetora/contracts'
import { Banner, Button, Dialog, Select, TextField, toast } from '@vetora/ui'
import { useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { refusalsOf } from '../api/refusals'
import { stockKey } from '../api/stock'
import { uuidv7 } from '../ids'
import { stacked } from './stacked'

type PlaceDialogProps = {
  me: Me
  /** The place to rename, or null for a new one. */
  place: StockPlaces['places'][number] | null
  onClose: () => void
}

/** A place stock is kept in: its name, and what it is (#71). Saving it again with the same id changes nothing. */
export function PlaceDialog({ me, place, onClose }: PlaceDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const [placeId] = useState(() => place?.id ?? uuidv7())
  const [failed, setFailed] = useState(false)
  const { control, handleSubmit, setError, formState } = useForm<NewStockPlace>({
    resolver: zodResolver(NewStockPlace),
    mode: 'onTouched',
    defaultValues: { name: place?.name ?? '', kind: place?.kind ?? 'cabinet' },
  })
  const close = () => {
    if (failed) void queryClient.invalidateQueries({ queryKey: stockKey(me) })
    onClose()
  }
  const save = handleSubmit(async (body) => {
    setFailed(false)
    try {
      const { data, error } = await api.PUT('/api/p/{practiceId}/stock/places/{placeId}', {
        params: { header: practiceParams(me).header, path: { practiceId: me.practice.id, placeId } },
        body,
      })
      if (refusalsOf(error)[0]?.code === 'name_taken') {
        return setError('name', { type: 'taken' }, { shouldFocus: true })
      }
      if (!data) return setFailed(true)
      void queryClient.invalidateQueries({ queryKey: stockKey(me) })
      toast({ title: t('toast.stock.place'), status: 'success' })
      onClose()
    } catch {
      setFailed(true)
    }
  })
  return (
    <Dialog
      open
      size="sm"
      title={place ? place.name : t('stock.addPlace')}
      onClose={close}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={close}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={formState.isSubmitting}>
            {t('action.save')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate style={stacked} onSubmit={save}>
        {failed ? (
          <Banner status="danger" title={t('error.save.title')}>
            {t('error.save.body')}
          </Banner>
        ) : null}
        <Controller
          control={control}
          name="name"
          render={({ field, fieldState }) => (
            <TextField
              label={t('stock.placeName')}
              required
              maxLength={PLACE_NAME_MAX}
              autoComplete="off"
              {...field}
              error={
                fieldState.error && t(fieldState.error.type === 'taken' ? 'field.placeNameTaken' : 'field.placeName')
              }
            />
          )}
        />
        <Controller
          control={control}
          name="kind"
          render={({ field }) => (
            <Select
              label={t('stock.placeKind')}
              name={field.name}
              value={field.value}
              onChange={(event) => field.onChange(event.target.value)}
              options={STOCK_LOCATION_KINDS.map((kind) => ({ value: kind, label: t(`stock.placeKinds.${kind}`) }))}
            />
          )}
        />
      </form>
    </Dialog>
  )
}
