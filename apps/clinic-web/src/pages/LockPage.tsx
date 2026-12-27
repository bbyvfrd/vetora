import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { type LockPeople, Unlock } from '@vetora/contracts'
import { AuthLayout, Banner, Button, compareText, Skeleton, TextField } from '@vetora/ui'
import { useCallback, useEffect, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import type { z } from 'zod'
import { api } from '../api/client'
import { noteActivity, placeOf, tellTabs, useOtherTabs } from '../idle-lock'
import { endSession, meQuery } from '../session'
import { LoadProblem } from './load-problem'
import { Brand, LanguageChoice, SignOutInstead } from './outside'

type Person = LockPeople['people'][number]

/**
 * The lock screen of a shared computer (#103; ADR 0019; spec #100, stories 7 and 8): who is working, and their PIN. They
 * go on as themselves, where they were when they are the one who locked it, and on Today when somebody else did.
 * Nothing of the person before stays in the page.
 */
export function LockPage() {
  const { t } = useTranslation()
  const router = useRouter()
  const queryClient = useQueryClient()
  const [person, setPerson] = useState<Person>()
  const people = useQuery({
    queryKey: ['lock', 'people'],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/lock/people')
      if (!data) throw new Error(`the lock answered ${response.status}`)
      return data
    },
  })
  useEffect(() => {
    queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== 'lock' })
    tellTabs('locked')
  }, [queryClient])

  const goOn = useCallback(
    async (personId?: string) => {
      const { id } = await queryClient.fetchQuery(meQuery)
      router.history.replace((personId === id && placeOf(id)) || '/')
    },
    [queryClient, router],
  )
  // Opened in another tab: this one follows.
  useOtherTabs(
    useCallback(
      (state) => {
        if (state === 'open') void goOn()
      },
      [goOn],
    ),
  )

  if (person) {
    return (
      <PinStep
        person={person}
        onOther={() => setPerson(undefined)}
        onOpen={async () => {
          noteActivity()
          tellTabs('open')
          await goOn(person.id)
        }}
      />
    )
  }
  const sorted = [...(people.data?.people ?? [])].sort((a, b) => compareText(a.displayName, b.displayName))
  return (
    <AuthLayout brand={<Brand />} title={t('lock.title')} subtitle={people.data?.clinic} footer={<LanguageChoice />}>
      {people.isPending ? <Skeleton variant="block" lines={3} /> : null}
      {people.isError ? <LoadProblem onRetry={() => void people.refetch()} /> : null}
      {people.data && sorted.length === 0 ? <p>{t('lock.nobody')}</p> : null}
      {sorted.map((one) => (
        <Button key={one.id} size="lg" fullWidth icon="account_circle" onClick={() => setPerson(one)}>
          {one.displayName}
        </Button>
      ))}
      <SignInInstead />
    </AuthLayout>
  )
}

/** End the session: whoever has no PIN, or needs to be a manager, signs in with their password. */
function SignInInstead() {
  const { t } = useTranslation()
  return <SignOutInstead signOut={endSession} label={t('lock.withPassword')} />
}

const PinField = Unlock.pick({ pin: true })
type PinField = z.infer<typeof PinField>

/** Why a PIN was refused, as the field under it says. */
const pinRefusals = { wrongPin: 'field.wrongPin', pinLocked: 'field.pinLocked' } as const
type PinRefusal = keyof typeof pinRefusals

function PinStep({ person, onOther, onOpen }: { person: Person; onOther: () => void; onOpen: () => Promise<void> }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { control, handleSubmit, setError, resetField } = useForm<PinField>({
    resolver: zodResolver(PinField),
    defaultValues: { pin: '' },
  })
  const open = useMutation({
    mutationFn: async ({ pin }: PinField): Promise<'open' | 'over' | PinRefusal> => {
      const { response } = await api.POST('/api/lock/open', { body: { personId: person.id, pin } })
      if (response.ok) return 'open'
      if (response.status === 401) return 'over'
      if (response.status === 403) return 'wrongPin'
      if (response.status === 429) return 'pinLocked'
      throw new Error(`the lock answered ${response.status}`)
    },
    onSuccess: async (answer) => {
      if (answer === 'open') return onOpen()
      if (answer === 'over') return navigate({ to: '/sign-in', search: { ended: true } })
      resetField('pin')
      setError('pin', { type: answer }, { shouldFocus: true })
    },
  })
  return (
    <AuthLayout
      brand={<Brand />}
      title={person.displayName}
      onSubmit={handleSubmit((fields) => open.mutate(fields))}
      footer={<LanguageChoice />}
    >
      {open.isError ? (
        <Banner status="danger" title={t('error.offline.title')}>
          {t('error.offline.body')}
        </Banner>
      ) : null}
      <Controller
        control={control}
        name="pin"
        render={({ field, fieldState: { error } }) => (
          <TextField
            label={t('own.pin')}
            type="password"
            inputMode="numeric"
            autoComplete="off"
            autoFocus
            {...field}
            error={error && t(pinRefusals[error.type as PinRefusal] ?? 'field.pin')}
          />
        )}
      />
      <Button variant="primary" size="lg" fullWidth type="submit" loading={open.isPending}>
        {t('lock.open')}
      </Button>
      <Button variant="ghost" fullWidth onClick={onOther}>
        {t('lock.somebodyElse')}
      </Button>
      <SignInInstead />
    </AuthLayout>
  )
}
