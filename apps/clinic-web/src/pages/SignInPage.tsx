import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { SignInCodeRequest } from '@vetora/contracts'
import { AuthLayout, Banner, Button, TextField } from '@vetora/ui'
import { type ChangeEvent, type FormEvent, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { setLanguage } from '../i18n'
import { type CodeResult, giveCode, meQuery, rememberedClinicCode, type SignInResult, signIn } from '../session'
import { Brand, LanguageChoice } from './outside'

type Field = 'clinicCode' | 'username' | 'password'

/**
 * The sign in page (spec #18, "Web app"; stories 1 to 4 and 7), outside the shell, as the design system's SignInPage
 * example lays it out: the stacked logo and its line, the clinic code (filled from this computer's last sign in), the
 * username and the password, one button, the line about a forgotten password, and the language choice in the three
 * languages' own names, which changes the page at once and is kept on this computer. A refusal is one message that
 * names none of the three as the wrong one, a locked username another (#20), and both clear the password; a session
 * that ended says so here. A manager's code is asked for next, on the same page (#101; ADR 0019).
 */
export function SignInPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { ended } = useSearch({ from: '/sign-in' })
  const [values, setValues] = useState<Record<Field, string>>(() => ({
    clinicCode: rememberedClinicCode(),
    username: '',
    password: '',
  }))
  const [missing, setMissing] = useState<Field[]>([])
  const [failure, setFailure] = useState<Exclude<SignInResult, 'signed-in' | 'code'> | 'codeOver'>()
  const [busy, setBusy] = useState(false)
  const [askCode, setAskCode] = useState(false)

  const change = (field: Field) => (event: ChangeEvent<HTMLInputElement>) =>
    setValues((current) => ({ ...current, [field]: event.target.value }))

  async function submit(event: FormEvent) {
    event.preventDefault()
    const empty = (Object.keys(values) as Field[]).filter((field) => values[field].trim() === '')
    setMissing(empty)
    if (empty.length > 0) return
    setBusy(true)
    setFailure(undefined)
    const result = await signIn(values.clinicCode, values.username, values.password)
    if (result === 'code') {
      setBusy(false)
      setAskCode(true)
      return
    }
    if (result !== 'signed-in') {
      setBusy(false)
      setFailure(result)
      if (result !== 'offline') setValues((current) => ({ ...current, password: '' }))
      return
    }
    await enter()
  }

  async function enter() {
    // Nothing of an earlier person stays; the app then speaks this person's language from the first page.
    queryClient.clear()
    try {
      setLanguage((await queryClient.fetchQuery(meQuery)).language)
    } catch {
      // the shell's guard asks again and shows what went wrong
    }
    await navigate({ to: '/' })
  }

  if (askCode) {
    const startAgain = (over: boolean) => {
      setAskCode(false)
      setFailure(over ? 'codeOver' : undefined)
      setValues((current) => ({ ...current, password: '' }))
    }
    return <CodeStep onSignedIn={enter} onStartAgain={startAgain} />
  }

  const fieldError = (field: Field) => (missing.includes(field) ? t('field.required') : undefined)

  return (
    <AuthLayout title={t('signin.title')} brand={<Brand />} onSubmit={submit} footer={<LanguageChoice />}>
      {failure === 'refused' && (
        <Banner status="danger" title={t('error.signin.title')}>
          {t('error.signin.body')}
        </Banner>
      )}
      {failure === 'codeOver' && (
        <Banner status="danger" title={t('error.codeOver.title')}>
          {t('error.codeOver.body')}
        </Banner>
      )}
      {failure === 'locked' && (
        <Banner status="danger" title={t('error.locked.title')}>
          {t('error.locked.body')}
        </Banner>
      )}
      {failure === 'offline' && (
        <Banner status="danger" title={t('error.offline.title')}>
          {t('error.offline.body')}
        </Banner>
      )}
      {ended && !failure && (
        <Banner status="danger" title={t('error.session.title')}>
          {t('error.session.body')}
        </Banner>
      )}
      <TextField
        label={t('signin.clinicCode')}
        name="clinic-code"
        autoComplete="organization"
        autoCapitalize="none"
        spellCheck={false}
        value={values.clinicCode}
        onChange={change('clinicCode')}
        error={fieldError('clinicCode')}
      />
      <TextField
        label={t('signin.username')}
        name="username"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        value={values.username}
        onChange={change('username')}
        error={fieldError('username')}
      />
      <TextField
        label={t('signin.password')}
        name="password"
        type="password"
        autoComplete="current-password"
        value={values.password}
        onChange={change('password')}
        error={fieldError('password')}
      />
      <Button variant="primary" size="lg" fullWidth type="submit" loading={busy}>
        {busy ? t('signin.submitting') : t('signin.submit')}
      </Button>
      <p>{t('signin.forgot')}</p>
    </AuthLayout>
  )
}

/** The code of a manager's authenticator app, or a recovery code: the second step, on a page of the same shape. */
function CodeStep({
  onSignedIn,
  onStartAgain,
}: {
  onSignedIn: () => Promise<void>
  onStartAgain: (over: boolean) => void
}) {
  const { t } = useTranslation()
  const { control, handleSubmit, resetField } = useForm<SignInCodeRequest>({
    resolver: zodResolver(SignInCodeRequest),
    defaultValues: { code: '' },
  })
  const [failure, setFailure] = useState<Exclude<CodeResult, 'signed-in' | 'over'>>()
  const [busy, setBusy] = useState(false)

  const submit = handleSubmit(async ({ code }) => {
    setBusy(true)
    setFailure(undefined)
    const result = await giveCode(code)
    if (result === 'signed-in') return onSignedIn()
    if (result === 'over') return onStartAgain(true)
    setBusy(false)
    setFailure(result)
    if (result !== 'offline') resetField('code')
  })

  return (
    <AuthLayout brand={<Brand />} title={t('signin.codeTitle')} onSubmit={submit} footer={<LanguageChoice />}>
      {failure === 'wrong' && (
        <Banner status="danger" title={t('error.code.title')}>
          {t('error.code.body')}
        </Banner>
      )}
      {failure === 'locked' && (
        <Banner status="danger" title={t('error.codeLocked.title')}>
          {t('error.codeLocked.body')}
        </Banner>
      )}
      {failure === 'offline' && (
        <Banner status="danger" title={t('error.offline.title')}>
          {t('error.offline.body')}
        </Banner>
      )}
      <Controller
        control={control}
        name="code"
        render={({ field, fieldState }) => (
          <TextField
            label={t('signin.code')}
            hint={t('signin.codeHint')}
            autoComplete="one-time-code"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            {...field}
            error={fieldState.error && t('field.code')}
          />
        )}
      />
      <Button variant="primary" size="lg" fullWidth type="submit" loading={busy}>
        {busy ? t('signin.submitting') : t('signin.submit')}
      </Button>
      <Button variant="ghost" fullWidth onClick={() => onStartAgain(false)}>
        {t('signin.startAgain')}
      </Button>
    </AuthLayout>
  )
}
