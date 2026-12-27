import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import { DELIVERY_CURRENCY, type ListedServices, type Me, ServiceCategory, ServiceChange } from '@vetora/contracts'
import { FormSection, formatMinorUnitsPlain, Select, TextField } from '@vetora/ui'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { servicesQuery } from '../api/invoices'
import { against } from '../api/patients'
import { practiceParams } from '../api/practice'
import { listedServicesQuery } from '../api/settings'
import { nameIn } from '../names'
import { ListedDialog, OnListField, useListedEntry } from './listed-dialog'
import { NamesFields, namesTyped, typedNames } from './listed-names'
import type { ListedService } from './PriceListPage'
import { typedMoney } from './typed-amount'

const currency = DELIVERY_CURRENCY
const Fields = z.object({
  names: typedNames,
  category: ServiceCategory,
  priceMinor: typedMoney(currency).pipe(ServiceChange.shape.priceMinor),
  active: z.boolean(),
})
type Typed = Omit<z.input<typeof Fields>, 'category'> & { category: ServiceCategory | '' }

type ServiceDialogProps = {
  me: Me
  /** The service to change; null for a new one. */
  service: ListedService | null
  onClose: () => void
}

/** A service: its names, its category and its price (#105). A price is what the next line is charged at. */
export function ServiceDialog({ me, service, onClose }: ServiceDialogProps) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const form = useForm<Typed, unknown, z.output<typeof Fields>>({
    resolver: zodResolver(Fields as z.ZodType<z.output<typeof Fields>, Typed>),
    mode: 'onTouched',
    defaultValues: {
      names: namesTyped(service?.names),
      category: service?.category ?? '',
      priceMinor: service ? formatMinorUnitsPlain(service.priceMinor, currency) : '',
      active: service?.active ?? true,
    },
  })
  const { control } = form
  const query = listedServicesQuery(me)
  const entry = useListedEntry<ListedServices, Typed>({
    id: service?.id,
    form,
    onAnswer: (answer) => {
      queryClient.setQueryData(query.queryKey, answer)
      void queryClient.invalidateQueries({ queryKey: servicesQuery(me).queryKey })
    },
    onReload: () => void queryClient.invalidateQueries({ queryKey: query.queryKey }),
    onClose,
    saved: t('toast.priceList.service'),
  })
  const path = { practiceId: me.practice.id, serviceId: entry.id }
  const save = form.handleSubmit(({ active, ...body }) =>
    entry.send(() =>
      service
        ? api.PUT('/api/p/{practiceId}/price-list/services/{serviceId}/details', {
            params: { path, header: against(me, service.version) },
            body: { ...body, active },
          })
        : api.PUT('/api/p/{practiceId}/price-list/services/{serviceId}', {
            params: { ...practiceParams(me), path },
            body,
          }),
    ),
  )
  return (
    <ListedDialog
      title={service ? nameIn(service.names, i18n.language) : t('priceList.addService')}
      entry={entry}
      dirty={form.formState.isDirty}
      onSubmit={save}
      onClose={onClose}
    >
      <NamesFields control={control} />
      <FormSection title={t('priceList.service')}>
        <Controller
          control={control}
          name="category"
          render={({ field, fieldState }) => (
            <Select
              label={t('priceList.category')}
              required
              placeholder={t('action.select')}
              options={ServiceCategory.options.map((value) => ({ value, label: t(`priceList.categories.${value}`) }))}
              {...field}
              error={fieldState.error && t('field.category')}
            />
          )}
        />
        <Controller
          control={control}
          name="priceMinor"
          render={({ field, fieldState }) => (
            <TextField
              label={t('priceList.price')}
              required
              inputMode="decimal"
              autoComplete="off"
              hint={service ? t('priceList.priceHint') : undefined}
              {...field}
              error={fieldState.error && t('field.price')}
            />
          )}
        />
        {service ? <OnListField control={control} name="active" /> : null}
      </FormSection>
    </ListedDialog>
  )
}
