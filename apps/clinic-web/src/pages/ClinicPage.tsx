import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { ClinicChange, type ClinicSettings, LOCK_MINUTES, type Me } from '@vetora/contracts'
import {
  Button,
  FormActions,
  FormSection,
  formatDuration,
  PageBody,
  Select,
  Skeleton,
  TextField,
  toast,
} from '@vetora/ui'
import { useState } from 'react'
import { type Control, Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { against } from '../api/patients'
import { clinicQuery } from '../api/settings'
import { meQuery } from '../session'
import { BranchesSection } from './BranchesSection'
import { blankToNull } from './blank-to-null'
import { ChangeProblem, useChanges } from './changes'
import { LogoSection } from './LogoSection'
import { LoadProblem } from './load-problem'
import { OptionalPhoneField } from './optional-phone-field'
import { SettingsPage } from './settings-page'
import { stacked } from './stacked'

/**
 * The clinic itself (#104; spec #100, stories 8 to 10): what its documents say of it, how soon a shared computer locks,
 * its logo, and its branches. The details are one form with one Save; a logo and a branch are saved by themselves.
 */
export function ClinicPage() {
  const { t } = useTranslation()
  const { data: me } = useSuspenseQuery(meQuery)
  const settings = useQuery(clinicQuery(me))
  return (
    <SettingsPage tab="clinic">
      {settings.data ? (
        <ClinicForm me={me} settings={settings.data} />
      ) : (
        <PageBody>
          <section aria-label={t('settings.clinic')} aria-busy={settings.isPending || undefined}>
            {settings.isError ? <LoadProblem onRetry={() => void settings.refetch()} /> : null}
            {settings.isPending ? <Skeleton variant="block" lines={4} /> : null}
          </section>
        </PageBody>
      )}
    </SettingsPage>
  )
}

const Fields = z.object({
  displayName: ClinicChange.shape.displayName,
  legalName: ClinicChange.shape.legalName,
  address: z.preprocess(blankToNull, ClinicChange.shape.address),
  phone: z.preprocess(blankToNull, ClinicChange.shape.phone),
  taxId: z.preprocess(blankToNull, ClinicChange.shape.taxId),
  lockAfterMinutes: z.coerce.number<string>().pipe(ClinicChange.shape.lockAfterMinutes),
})
type Typed = {
  displayName: string
  legalName: string
  address: string
  phone: string
  taxId: string
  lockAfterMinutes: string
}

const typedOf = (settings: ClinicSettings): Typed => ({
  displayName: settings.displayName,
  legalName: settings.legalName,
  address: settings.address ?? '',
  phone: settings.phone ?? '',
  taxId: settings.taxId ?? '',
  lockAfterMinutes: String(settings.lockAfterMinutes),
})
const sameDetails = (a: ClinicSettings, b: ClinicSettings) => JSON.stringify(typedOf(a)) === JSON.stringify(typedOf(b))

function ClinicForm({ me, settings }: { me: Me; settings: ClinicSettings }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const query = clinicQuery(me)
  const [opened, setOpened] = useState(settings)
  const { control, handleSubmit, reset, formState } = useForm<Typed, unknown, ClinicChange>({
    resolver: zodResolver(Fields as z.ZodType<ClinicChange, Typed>),
    mode: 'onTouched',
    defaultValues: typedOf(settings),
  })
  const changes = useChanges<ClinicSettings>((answer) => {
    queryClient.setQueryData(query.queryKey, answer)
    // The rail and the printed documents name the clinic.
    void queryClient.invalidateQueries({ queryKey: meQuery.queryKey })
  })
  // A new logo makes the settings newer without changing what this form holds.
  const { version } = sameDetails(opened, settings) ? settings : opened
  const show = (now: ClinicSettings) => {
    setOpened(now)
    reset(typedOf(now))
    changes.clearProblem()
  }
  const save = handleSubmit(async (body) => {
    const saved = await changes.send(async () => {
      const answer = await api.PUT('/api/p/{practiceId}/settings', {
        params: { path: { practiceId: me.practice.id }, header: against(me, version) },
        body,
      })
      if (answer.data) show(answer.data)
      return answer
    })
    if (saved) toast({ title: t('toast.clinic.saved'), status: 'success' })
  })
  const reload = async () => {
    const { data } = await queryClient.fetchQuery(query).then(
      (data) => ({ data }),
      () => ({ data: undefined }),
    )
    if (data) show(data)
  }

  return (
    <>
      <PageBody>
        <form id="clinic" noValidate style={stacked} onSubmit={save}>
          <ChangeProblem problem={changes.problem} onReload={() => void reload()} />
          <FormSection layout="side" title={t('clinic.details')} description={t('clinic.detailsNote')}>
            <ClinicText
              control={control}
              name="displayName"
              label="clinic.displayName"
              error="field.clinicName"
              required
            />
            <ClinicText control={control} name="legalName" label="clinic.legalName" error="field.legalName" required />
            <ClinicText
              control={control}
              name="address"
              label="clinic.address"
              hint="clinic.addressHint"
              error="field.address"
            />
            <OptionalPhoneField control={control} name="phone" />
            <ClinicText control={control} name="taxId" label="clinic.taxId" error="field.taxId" numeric />
          </FormSection>
          <FormSection layout="side" title={t('clinic.computers')} description={t('clinic.computersNote')}>
            <Controller
              control={control}
              name="lockAfterMinutes"
              render={({ field }) => (
                <Select
                  label={t('clinic.lockAfter')}
                  options={LOCK_MINUTES.map((minutes) => ({
                    value: String(minutes),
                    label: formatDuration(minutes),
                  }))}
                  {...field}
                />
              )}
            />
          </FormSection>
        </form>
        <LogoSection me={me} hash={settings.logoHash} />
        <BranchesSection me={me} branches={settings.branches} />
      </PageBody>
      <FormActions note={formState.isDirty ? t('clinic.unsaved') : undefined}>
        <Button disabled={!formState.isDirty} onClick={() => show(settings)}>
          {t('clinic.discard')}
        </Button>
        <Button variant="primary" type="submit" form="clinic" loading={changes.sending}>
          {t('action.saveChanges')}
        </Button>
      </FormActions>
    </>
  )
}

type ClinicTextProps = {
  control: Control<Typed, unknown, ClinicChange>
  name: 'displayName' | 'legalName' | 'address' | 'taxId'
  label: 'clinic.displayName' | 'clinic.legalName' | 'clinic.address' | 'clinic.taxId'
  hint?: 'clinic.addressHint'
  error: 'field.clinicName' | 'field.legalName' | 'field.address' | 'field.taxId'
  required?: boolean
  numeric?: boolean
}

function ClinicText({ control, name, label, hint, error, required, numeric }: ClinicTextProps) {
  const { t } = useTranslation()
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <TextField
          label={t(label)}
          hint={hint && t(hint)}
          required={required}
          autoComplete="off"
          inputMode={numeric ? 'numeric' : undefined}
          {...field}
          error={fieldState.error && t(error)}
        />
      )}
    />
  )
}
