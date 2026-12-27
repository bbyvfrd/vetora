import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type LoginAct, type Me, StaffChange, type StaffMember } from '@vetora/contracts'
import { Banner, Button, Card, DetailList, Dialog, Drawer, formatTime, toast } from '@vetora/ui'
import { useId, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import type { z } from 'zod'
import { api } from '../api/client'
import { against } from '../api/patients'
import { practiceParams } from '../api/practice'
import { settingsKey } from '../api/settings'
import { meQuery } from '../session'
import { wallClock } from '../time'
import { ChangeProblem, type Problem } from './changes'
import { LoginState, type MadePassword } from './StaffPage'
import { rowActions, stacked } from './stacked'
import { StaffNameField, StaffRolesField } from './staff-fields'

type StaffDrawerProps = {
  me: Me
  /** The colleague as the list has them now. */
  member: StaffMember
  onClose: () => void
  onMade: (made: MadePassword) => void
}

type Act = LoginAct['act'] | 'password'
/** What an act undoes nothing of is asked about first. */
type Confirmed = 'password' | 'removeApp' | 'close'

const sameDetails = (a: StaffMember, b: StaffMember) =>
  a.displayName === b.displayName && a.roles.join() === b.roles.join()

/** A colleague's name and roles, and their login (#102; spec #100, stories 5 and 6). */
export function StaffDrawer({ me, member, onClose, onMade }: StaffDrawerProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const [opened, setOpened] = useState(member)
  const [confirming, setConfirming] = useState<Confirmed>()
  const [problem, setProblem] = useState<Problem>()
  const isMe = member.id === me.id
  const path = { practiceId: me.practice.id, staffId: member.id }
  const { control, handleSubmit, reset } = useForm<z.input<typeof StaffChange>, unknown, StaffChange>({
    resolver: zodResolver(StaffChange),
    mode: 'onTouched',
    defaultValues: { displayName: member.displayName, roles: member.roles },
  })
  // Closing or opening the login makes the list's row newer without changing what this form holds.
  const { version } = sameDetails(opened, member) ? member : opened

  const save = useMutation({
    mutationFn: async (body: StaffChange) => {
      const { response } = await api.PUT('/api/p/{practiceId}/staff/{staffId}/details', {
        params: { path, header: against(me, version) },
        body,
      })
      return response.ok ? undefined : response.status === 412 ? ('conflict' as const) : ('save' as const)
    },
    onSuccess: (refused) => {
      setProblem(refused)
      if (refused) return
      if (isMe) void queryClient.invalidateQueries({ queryKey: meQuery.queryKey })
      toast({ title: t('toast.staff.saved'), status: 'success' })
      onClose()
    },
    onError: () => setProblem('save'),
    onSettled: () => queryClient.invalidateQueries({ queryKey: settingsKey(me) }),
  })
  const reload = () => {
    setOpened(member)
    reset({ displayName: member.displayName, roles: member.roles })
    setProblem(undefined)
  }

  const act = useMutation({
    mutationFn: async (what: Act): Promise<string | undefined> => {
      const params = { ...practiceParams(me), path }
      const { data, response } =
        what === 'password'
          ? await api.POST('/api/p/{practiceId}/staff/{staffId}/password', { params })
          : {
              data: undefined,
              ...(await api.POST('/api/p/{practiceId}/staff/{staffId}/login', { params, body: { act: what } })),
            }
      if (!response.ok) throw new Error(`a login answered ${response.status}`)
      return data?.password
    },
    onSuccess: (password, what) => {
      setProblem(undefined)
      if (password) onMade({ displayName: member.displayName, handle: member.handle, password })
      else if (what !== 'password') toast({ title: t(`toast.staff.${what}`), status: 'success' })
    },
    onError: () => setProblem('save'),
    onSettled: () => {
      setConfirming(undefined)
      return queryClient.invalidateQueries({ queryKey: settingsKey(me) })
    },
  })

  return (
    <>
      <Drawer
        open
        title={member.displayName}
        onClose={onClose}
        closeLabel={t('action.close')}
        footer={
          <>
            <Button onClick={onClose}>{t('action.cancel')}</Button>
            <Button variant="primary" type="submit" form={formId} loading={save.isPending}>
              {t('action.save')}
            </Button>
          </>
        }
      >
        <div style={stacked}>
          <ChangeProblem problem={problem} onReload={reload} />
          <form id={formId} noValidate style={stacked} onSubmit={handleSubmit((body) => save.mutate(body))}>
            <StaffNameField control={control} name="displayName" />
            <StaffRolesField control={control} name="roles" ownRoles={isMe} />
          </form>
          <Card title={t('staff.login')}>
            <div style={stacked}>
              <DetailList
                items={[
                  { label: t('staff.username'), value: member.handle },
                  { label: t('staff.state'), value: <LoginState {...member} /> },
                  { label: t('own.app'), value: t(member.twoFactor ? 'answer.yes' : 'answer.no') },
                  { label: t('own.pin'), value: t(member.hasPin ? 'answer.yes' : 'answer.no') },
                ]}
              />
              {member.lockedUntil ? (
                <Banner status="warning" title={t('staff.locked')}>
                  {t('staff.lockedNote', {
                    time: formatTime(wallClock(member.lockedUntil, me.practice.timeZone)),
                  })}
                </Banner>
              ) : null}
              {isMe ? (
                <p>{t('staff.ownLogin')}</p>
              ) : (
                <div style={rowActions}>
                  {member.lockedUntil ? (
                    <Button loading={act.isPending && act.variables === 'unlock'} onClick={() => act.mutate('unlock')}>
                      {t('staff.acts.unlock')}
                    </Button>
                  ) : null}
                  {member.active ? (
                    <Button onClick={() => setConfirming('password')}>{t('staff.acts.password')}</Button>
                  ) : null}
                  {member.twoFactor ? (
                    <Button onClick={() => setConfirming('removeApp')}>{t('staff.acts.removeApp')}</Button>
                  ) : null}
                  {member.active ? (
                    <Button onClick={() => setConfirming('close')}>{t('staff.acts.close')}</Button>
                  ) : (
                    <Button loading={act.isPending} onClick={() => act.mutate('open')}>
                      {t('staff.acts.open')}
                    </Button>
                  )}
                </div>
              )}
            </div>
          </Card>
        </div>
      </Drawer>
      {confirming ? (
        <Dialog
          open
          size="sm"
          title={t(`staff.acts.${confirming}`)}
          onClose={() => setConfirming(undefined)}
          closeLabel={t('action.close')}
          footer={
            <>
              <Button onClick={() => setConfirming(undefined)}>{t('action.cancel')}</Button>
              <Button variant="primary" loading={act.isPending} onClick={() => act.mutate(confirming)}>
                {t(`staff.acts.${confirming}`)}
              </Button>
            </>
          }
        >
          <p>{t(`staff.confirm.${confirming}`)}</p>
        </Dialog>
      ) : null}
    </>
  )
}
