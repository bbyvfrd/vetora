import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { AuthLayout, Button, toast } from '@vetora/ui'
import { useTranslation } from 'react-i18next'
import { meQuery, signOut } from '../session'
import { Brand, SignOutInstead } from './outside'
import { PasswordFields, usePasswordForm } from './own-password'

/**
 * Before anything else for a person whose password the manager made (#102; ADR 0020): they choose one nobody else
 * knows, and then the app opens.
 */
export function ChoosePasswordPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: me } = useSuspenseQuery(meQuery)
  const { form, save, submit } = usePasswordForm(async () => {
    await queryClient.refetchQueries({ queryKey: meQuery.queryKey })
    toast({ title: t('toast.passwordChanged'), status: 'success' })
    await navigate({ to: '/' })
  })
  return (
    <AuthLayout
      brand={<Brand />}
      title={t('firstPassword.title')}
      subtitle={t('firstPassword.body')}
      onSubmit={(event) => void submit(event)}
    >
      <PasswordFields form={form} save={save} />
      <Button variant="primary" size="lg" fullWidth type="submit" loading={save.isPending}>
        {t('action.continue')}
      </Button>
      <SignOutInstead signOut={() => signOut(me.id)} label={t('account.signOut')} />
    </AuthLayout>
  )
}
