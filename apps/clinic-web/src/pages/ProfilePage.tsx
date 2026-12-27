import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { Language } from '@vetora/contracts'
import { isLanguage, languageNames, languages } from '@vetora/i18n'
import { Banner, Button, Card, DetailList, PageBody, PageHeader, Select } from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { chooseBranch, useLocationOf } from '../api/practice'
import { setLanguage } from '../i18n'
import { meQuery, signOut } from '../session'
import { PasswordDialog, PinDialog, RemovePinDialog } from './OwnLoginDialogs'
import { rowActions, stacked } from './stacked'

/**
 * The profile, where the rail's account entry opens (spec #18, "Web app"; stories 9, 11 and 12): who is signed in, at
 * which clinic and in which roles, their language, saved to their login so it follows them to any computer, and Sign
 * out, after which the sign in page shows with the clinic code still filled in. How they sign in is theirs to change
 * (#101, #103): the password, a manager's authenticator app, the PIN that opens a shared computer.
 */
export function ProfilePage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: me } = useSuspenseQuery(meQuery)

  // The page changes at once; a save the API refuses puts the language back as the login holds it.
  const saveLanguage = useMutation({
    mutationFn: async (language: Language) => {
      const { response } = await api.PUT('/api/me/language', { body: { language } })
      if (response.status !== 204) throw new Error(`the language was not saved: ${response.status}`)
    },
    onMutate: (language) => {
      const previous = me.language
      queryClient.setQueryData(meQuery.queryKey, (current) => current && { ...current, language })
      setLanguage(language)
      return { previous }
    },
    onError: (_error, _language, context) => {
      if (!context) return
      queryClient.setQueryData(meQuery.queryKey, (current) => current && { ...current, language: context.previous })
      setLanguage(context.previous)
    },
  })

  const branch = useLocationOf(me)
  const [open, setOpen] = useState<'password' | 'pin' | 'removePin'>()
  // Somebody who is only a manager would have no role after a PIN (ADR 0019).
  const mayHavePin = me.practice.roles.some((role) => role !== 'manager')

  async function signOutHere() {
    await signOut(me.id)
    await navigate({ to: '/sign-in' })
    queryClient.clear()
  }

  return (
    <>
      <PageHeader
        title={t('account.profile')}
        subtitle={me.displayName}
        actions={
          <Button icon="logout" onClick={() => void signOutHere()}>
            {t('account.signOut')}
          </Button>
        }
      />
      <PageBody width="narrow">
        <DetailList
          items={[
            { label: t('account.clinic'), value: me.practice.name },
            { label: t('account.role'), value: me.practice.roles.map((role) => t(`role.${role}`)).join(', ') },
          ]}
        />
        <Select
          label={t('language.label')}
          value={me.language}
          onChange={(event) => {
            if (isLanguage(event.target.value)) saveLanguage.mutate(event.target.value)
          }}
          options={languages.map((language) => ({ value: language, label: languageNames[language] }))}
        />
        {me.locations.length > 1 ? (
          <Select
            label={t('branch.here')}
            hint={t('branch.hereHint')}
            value={branch?.id}
            onChange={(event) => chooseBranch(queryClient, me, event.target.value)}
            options={me.locations.map(({ id, name }) => ({ value: id, label: name }))}
          />
        ) : null}
        <Card title={t('own.signIn')}>
          <div style={stacked}>
            {me.signedInThemselves ? null : (
              <Banner status="info" title={t('own.byPin')}>
                {t('own.byPinBody')}
              </Banner>
            )}
            <DetailList
              items={[
                ...(me.twoFactor ? [{ label: t('own.app'), value: t('own.appOn') }] : []),
                ...(mayHavePin ? [{ label: t('own.pin'), value: t(me.hasPin ? 'own.pinOn' : 'own.pinOff') }] : []),
              ]}
            />
            {mayHavePin ? <p>{t('own.pinWhy')}</p> : null}
            <div style={rowActions}>
              <Button onClick={() => setOpen('password')}>{t('own.changePassword')}</Button>
              {mayHavePin ? (
                <Button onClick={() => setOpen('pin')}>{t(me.hasPin ? 'own.changePin' : 'own.setPin')}</Button>
              ) : null}
              {me.hasPin ? <Button onClick={() => setOpen('removePin')}>{t('own.removePin')}</Button> : null}
              {me.twoFactor && me.signedInThemselves ? (
                <Button onClick={() => void navigate({ to: '/two-factor' })}>{t('own.newPhone')}</Button>
              ) : null}
            </div>
          </div>
        </Card>
      </PageBody>
      {open === 'password' ? <PasswordDialog onClose={() => setOpen(undefined)} /> : null}
      {open === 'pin' ? <PinDialog me={me} onClose={() => setOpen(undefined)} /> : null}
      {open === 'removePin' ? <RemovePinDialog onClose={() => setOpen(undefined)} /> : null}
    </>
  )
}
