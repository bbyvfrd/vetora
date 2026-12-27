import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import type { StaffMember } from '@vetora/contracts'
import { Badge, Button, compareText, PageBody, Skeleton, Table, type TableColumn } from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { staffQuery } from '../api/settings'
import { meQuery } from '../session'
import { LoadProblem } from './load-problem'
import { NewStaffDialog } from './NewStaffDialog'
import { StaffDrawer } from './StaffDrawer'
import { StaffPasswordDialog } from './StaffPasswordDialog'
import { SettingsPage } from './settings-page'

/** A password that was just made, and who it is for: shown once (ADR 0020). */
export type MadePassword = { displayName: string; handle: string; password: string }

/** The staff and their logins (#102; spec #100, stories 3 to 6): open ones first, each edited in a drawer. */
export function StaffPage() {
  const { t } = useTranslation()
  const { data: me } = useSuspenseQuery(meQuery)
  const staff = useQuery(staffQuery(me))
  const [adding, setAdding] = useState(false)
  const [editedId, setEditedId] = useState<string>()
  const [made, setMade] = useState<MadePassword>()

  const columns: TableColumn<StaffMember>[] = [
    { key: 'displayName', header: t('staff.name') },
    { key: 'handle', header: t('staff.username') },
    {
      key: 'roles',
      header: t('staff.roles'),
      render: ({ roles }) => roles.map((role) => t(`role.${role}`)).join(', '),
    },
    {
      key: 'login',
      header: t('staff.login'),
      render: ({ twoFactor, hasPin }) =>
        [t(twoFactor ? 'staff.withCode' : 'staff.withPassword'), ...(hasPin ? [t('own.pin')] : [])].join(', '),
    },
    { key: 'state', header: t('staff.state'), render: (member) => <LoginState {...member} /> },
    {
      key: 'actions',
      header: t('stock.actions'),
      render: ({ id, displayName }) => (
        <Button
          size="sm"
          icon="edit"
          aria-label={`${t('action.edit')}: ${displayName}`}
          onClick={() => setEditedId(id)}
        >
          {t('action.edit')}
        </Button>
      ),
    },
  ]
  const rows = staff.data?.toSorted(
    (a, b) => Number(b.active) - Number(a.active) || compareText(a.displayName, b.displayName),
  )
  const edited = staff.data?.find(({ id }) => id === editedId)
  return (
    <SettingsPage
      tab="staff"
      actions={
        <Button variant="primary" icon="person_add" onClick={() => setAdding(true)}>
          {t('staff.add')}
        </Button>
      }
    >
      <PageBody>
        <section aria-label={t('settings.staff')} aria-busy={staff.isFetching || undefined}>
          {staff.isError ? <LoadProblem onRetry={() => void staff.refetch()} /> : null}
          {staff.isPending ? <Skeleton variant="block" lines={4} /> : null}
          {rows ? <Table caption={t('settings.staff')} columns={columns} rows={rows} rowKey={({ id }) => id} /> : null}
        </section>
      </PageBody>
      {adding ? <NewStaffDialog me={me} onClose={() => setAdding(false)} onMade={setMade} /> : null}
      {edited ? (
        <StaffDrawer key={edited.id} me={me} member={edited} onClose={() => setEditedId(undefined)} onMade={setMade} />
      ) : null}
      {made ? <StaffPasswordDialog code={me.practice.code} made={made} onClose={() => setMade(undefined)} /> : null}
    </SettingsPage>
  )
}

/** Whether the login lets its person in, and what is in the way. */
export function LoginState({ active, lockedUntil, temporaryPassword }: StaffMember) {
  const { t } = useTranslation()
  if (!active) return <Badge>{t('staff.closed')}</Badge>
  if (lockedUntil) return <Badge status="danger">{t('staff.locked')}</Badge>
  if (temporaryPassword) return <Badge status="info">{t('staff.firstPassword')}</Badge>
  return <Badge status="success">{t('staff.open')}</Badge>
}
