import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { OwnPasswordCheck, TwoFactorConfirm, type TwoFactorSetup } from '@vetora/contracts'
import { AuthLayout, Button, TextField, toast } from '@vetora/ui'
import { type CSSProperties, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { meQuery, signOut } from '../session'
import { CopyButton } from './copy-button'
import { Brand, SignOutInstead } from './outside'
import { NotSaved, OwnPasswordField, passwordAnswer } from './own-password'
import { QrCode } from './qr-code'

/** Layout glue: the ten codes in two columns. */
const codeList: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, 1fr)',
  gap: 'var(--space-2)',
  margin: 0,
  padding: 0,
  listStyle: 'none',
}

/**
 * A manager sets up the authenticator app they sign in with (#101; ADR 0019), before anything else when they have none,
 * and from their profile for a new phone, the earlier one working until the first code of it: the password, what the app scans and its first code, then the recovery
 * codes, shown this once. The page is outside the shell, so the codes stay on screen until the person says they kept
 * them.
 */
export function TwoFactorPage() {
  const [setUp, setSetUp] = useState<TwoFactorSetup>()
  const [confirmed, setConfirmed] = useState(false)
  if (!setUp) return <PasswordStep onStarted={setSetUp} />
  if (!confirmed) return <AppStep setUp={setUp} onConfirmed={() => setConfirmed(true)} />
  return <RecoveryStep codes={setUp.recoveryCodes} />
}

/** Leaves the set up: back to the profile for who has an app already, out of the session for who has to have one. */
function Leave() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { data: me } = useSuspenseQuery(meQuery)
  if (me.mustDo) return <SignOutInstead signOut={() => signOut(me.id)} label={t('account.signOut')} />
  return (
    <Button variant="ghost" fullWidth onClick={() => void navigate({ to: '/profile' })}>
      {t('action.cancel')}
    </Button>
  )
}

function PasswordStep({ onStarted }: { onStarted: (setUp: TwoFactorSetup) => void }) {
  const { t } = useTranslation()
  const { data: me } = useSuspenseQuery(meQuery)
  const form = useForm<OwnPasswordCheck>({ resolver: zodResolver(OwnPasswordCheck), defaultValues: { password: '' } })
  const start = useMutation({
    mutationFn: async (body: OwnPasswordCheck) => {
      const { data, response } = await api.POST('/api/me/two-factor', { body })
      return data ?? passwordAnswer(response)
    },
    onSuccess: (answer) => {
      if (typeof answer === 'object') return onStarted(answer)
      if (answer !== 'done') form.setError('password', { type: answer }, { shouldFocus: true })
    },
  })
  return (
    <AuthLayout
      brand={<Brand />}
      title={t('twoFactor.title')}
      subtitle={me.twoFactor ? t('own.newPhoneNote') : t('twoFactor.intro')}
      onSubmit={form.handleSubmit((body) => start.mutate(body))}
    >
      {start.isError ? <NotSaved /> : null}
      <OwnPasswordField form={form} name="password" label={t('own.currentPassword')} />
      <Button variant="primary" size="lg" fullWidth type="submit" loading={start.isPending}>
        {t('action.continue')}
      </Button>
      <Leave />
    </AuthLayout>
  )
}

function AppStep({ setUp, onConfirmed }: { setUp: TwoFactorSetup; onConfirmed: () => void }) {
  const { t } = useTranslation()
  const { control, handleSubmit, setError } = useForm<TwoFactorConfirm>({
    resolver: zodResolver(TwoFactorConfirm),
    defaultValues: { code: '' },
  })
  const confirm = useMutation({
    mutationFn: async (body: TwoFactorConfirm) => {
      const { response } = await api.POST('/api/me/two-factor/confirm', { body })
      if (response.ok) return true
      if (response.status === 400) return false
      throw new Error(`the set up answered ${response.status}`)
    },
    onSuccess: (right) => (right ? onConfirmed() : setError('code', { type: 'wrong' }, { shouldFocus: true })),
  })
  return (
    <AuthLayout brand={<Brand />} title={t('twoFactor.scan')} onSubmit={handleSubmit((body) => confirm.mutate(body))}>
      {confirm.isError ? <NotSaved /> : null}
      <QrCode text={setUp.uri} label={t('twoFactor.scan')} />
      <p>
        {t('twoFactor.key')}
        <br />
        {/* In fours, as the apps show it; copied, the spaces do no harm. */}
        <code>{setUp.key.match(/.{1,4}/g)?.join(' ')}</code>
      </p>
      <Controller
        control={control}
        name="code"
        render={({ field, fieldState }) => (
          <TextField
            label={t('twoFactor.firstCode')}
            required
            inputMode="numeric"
            autoComplete="one-time-code"
            {...field}
            error={fieldState.error && t(fieldState.error.type === 'wrong' ? 'field.wrongCode' : 'field.code')}
          />
        )}
      />
      <Button variant="primary" size="lg" fullWidth type="submit" loading={confirm.isPending}>
        {t('action.continue')}
      </Button>
      <Leave />
    </AuthLayout>
  )
}

function RecoveryStep({ codes }: { codes: string[] }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const finish = useMutation({
    mutationFn: async () => {
      // Asked again only now: until then the guard would have taken the codes off the screen.
      await queryClient.refetchQueries({ queryKey: meQuery.queryKey })
      toast({ title: t('toast.appSetUp'), status: 'success' })
      await navigate({ to: '/' })
    },
  })
  return (
    <AuthLayout brand={<Brand />} title={t('twoFactor.recovery')} subtitle={t('twoFactor.recoveryBody')}>
      <ul aria-label={t('twoFactor.recovery')} style={codeList}>
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ul>
      <CopyButton text={codes.join('\n')} label={t('twoFactor.copy')} copied={t('twoFactor.copied')} />
      <Button variant="primary" size="lg" fullWidth loading={finish.isPending} onClick={() => finish.mutate()}>
        {t('twoFactor.kept')}
      </Button>
    </AuthLayout>
  )
}
