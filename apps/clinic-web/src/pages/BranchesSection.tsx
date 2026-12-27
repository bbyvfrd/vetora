import type { Branch, Me } from '@vetora/contracts'
import { Badge, Button, compareText, FormSection, formatPhone, Table, type TableColumn } from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BranchDialog } from './BranchDialog'
import { rowActions, stacked } from './stacked'

/** The clinic's branches, the main one first (#104; spec #100, story 10): one more is added, each is changed. */
export function BranchesSection({ me, branches }: { me: Me; branches: Branch[] }) {
  const { t } = useTranslation()
  /** The branch in the dialog; null for a new one, undefined while it is closed. */
  const [edited, setEdited] = useState<Branch | null>()
  const columns: TableColumn<Branch>[] = [
    {
      key: 'name',
      header: t('branch.name'),
      render: ({ name, isDefault }) => (
        <>
          {name} {isDefault ? <Badge status="info">{t('branch.default')}</Badge> : null}
        </>
      ),
    },
    { key: 'address', header: t('clinic.address') },
    { key: 'phone', header: t('client.phone'), render: ({ phone }) => phone && formatPhone(phone) },
    {
      key: 'actions',
      header: t('stock.actions'),
      render: (branch) => (
        <Button
          size="sm"
          icon="edit"
          aria-label={`${t('action.edit')}: ${branch.name}`}
          onClick={() => setEdited(branch)}
        >
          {t('action.edit')}
        </Button>
      ),
    },
  ]
  return (
    <FormSection columns={1} title={t('branch.title')} description={t('branch.note')}>
      <div style={stacked}>
        <Table
          caption={t('branch.title')}
          columns={columns}
          rows={branches.toSorted((a, b) => Number(b.isDefault) - Number(a.isDefault) || compareText(a.name, b.name))}
          rowKey={({ id }) => id}
        />
        <div style={rowActions}>
          <Button icon="add" onClick={() => setEdited(null)}>
            {t('branch.add')}
          </Button>
        </div>
      </div>
      {edited === undefined ? null : <BranchDialog me={me} branch={edited} onClose={() => setEdited(undefined)} />}
    </FormSection>
  )
}
