import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation } from '@tanstack/react-query'
import { type Me, PhoneLookup, type PhoneLookupResult } from '@vetora/contracts'
import { Banner, Button, FormSection, TextField } from '@vetora/ui'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'

type PhoneSearchProps = { me: Me; onFound: (phone: string, result: PhoneLookupResult) => void }

/** The phone it starts with, looked up by a POST, so the number never reaches a URL (spec 0001). */
export function PhoneSearch({ me, onFound }: PhoneSearchProps) {
  const { t } = useTranslation()
  const { control, handleSubmit } = useForm({ resolver: zodResolver(PhoneLookup), defaultValues: { phone: '' } })
  const lookup = useMutation({
    mutationFn: async ({ phone }: PhoneLookup) => {
      const { data, response } = await api.POST('/api/p/{practiceId}/clients/lookup', {
        params: practiceParams(me),
        body: { phone },
      })
      if (!data) throw new Error(`lookup answered ${response.status}`)
      return data
    },
    // The number as typed, which a new client's contact keeps beside its normalised form.
    onSuccess: (result, { phone }) => onFound(phone, result),
  })
  return (
    <form noValidate onSubmit={handleSubmit((values) => lookup.mutate(values))}>
      {lookup.isError ? (
        <Banner status="danger" title={t('error.load.title')}>
          {t('error.load.body')}
        </Banner>
      ) : null}
      <FormSection title={t('client.phone')} columns={1}>
        <Controller
          control={control}
          name="phone"
          render={({ field, fieldState }) => (
            <TextField
              label={t('client.phone')}
              type="tel"
              inputMode="tel"
              autoComplete="off"
              required
              name={field.name}
              value={field.value}
              onChange={field.onChange}
              onBlur={field.onBlur}
              error={
                fieldState.error ? (field.value.trim() === '' ? t('field.required') : t('field.phone')) : undefined
              }
            />
          )}
        />
        <div>
          <Button type="submit" icon="search" loading={lookup.isPending}>
            {t('newVisit.search')}
          </Button>
        </div>
      </FormSection>
    </form>
  )
}
