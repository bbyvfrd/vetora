import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import type { Protocols } from '@vetora/contracts'
import { Button, formatNumber, PageBody, PageHeader, Skeleton, Table, type TableColumn } from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { protocolsQuery } from '../api/protocols'
import { nameIn } from '../names'
import { meQuery } from '../session'
import { LoadProblem } from './load-problem'
import { ProtocolDialog } from './ProtocolDialog'
import { speciesQuery } from './registration-fields'

type Protocol = Protocols['protocols'][number]

/**
 * How long until the next vaccination, deworming or parasite treatment of each species (#92; spec #90, story 6; PT-3),
 * for the vets and the manager: the species in their own order, the protocols taken out of use too.
 */
export function ProtocolsPage() {
  const { t, i18n } = useTranslation()
  const { data: me } = useSuspenseQuery(meQuery)
  const protocols = useQuery(protocolsQuery(me))
  const species = useQuery(speciesQuery(me))
  const [editing, setEditing] = useState<Protocol | 'new'>()
  const bySpecies = species.data?.species ?? []
  const rows = bySpecies.flatMap(({ id }) => protocols.data?.protocols.filter((item) => item.speciesId === id) ?? [])
  const nameOf = (names: Protocol['name']) => nameIn(names, i18n.language)
  const number = (value: number | undefined) => (value === undefined ? null : formatNumber(value))

  const columns: TableColumn<Protocol>[] = [
    {
      key: 'species',
      header: t('patient.species'),
      render: ({ speciesId }) => {
        const row = bySpecies.find(({ id }) => id === speciesId)
        return row ? nameOf(row.name) : null
      },
    },
    { key: 'kind', header: t('protocol.kindTitle'), render: ({ kind }) => t(`protocol.kind.${kind}`) },
    { key: 'name', header: t('protocol.name'), render: ({ name }) => nameOf(name) },
    { key: 'days', header: t('protocol.interval'), numeric: true, render: ({ interval }) => number(interval.days) },
    {
      key: 'youngUntil',
      header: t('protocol.youngUntil'),
      numeric: true,
      render: ({ interval }) => number(interval.young?.untilWeeks),
    },
    {
      key: 'youngDays',
      header: t('protocol.youngInterval'),
      numeric: true,
      render: ({ interval }) => number(interval.young?.days),
    },
    {
      key: 'active',
      header: t('protocol.offered'),
      render: ({ active }) => t(active ? 'answer.yes' : 'answer.no'),
    },
    {
      key: 'actions',
      header: t('stock.actions'),
      render: (row) => (
        <Button
          size="sm"
          icon="edit"
          aria-label={`${t('action.edit')}: ${nameOf(row.name)}`}
          onClick={() => setEditing(row)}
        >
          {t('action.edit')}
        </Button>
      ),
    },
  ]
  const failed = protocols.isError || species.isError
  const pending = protocols.isPending || species.isPending
  return (
    <>
      <PageHeader
        title={t('protocol.title')}
        actions={
          <Button variant="primary" icon="add" disabled={!species.data} onClick={() => setEditing('new')}>
            {t('protocol.add')}
          </Button>
        }
      />
      <PageBody>
        {failed ? <LoadProblem onRetry={() => void Promise.all([protocols.refetch(), species.refetch()])} /> : null}
        <div aria-busy={(pending && !failed) || undefined}>
          {pending && !failed ? <Skeleton variant="block" lines={6} /> : null}
          {protocols.data && species.data ? (
            <Table caption={t('protocol.title')} columns={columns} rows={rows} rowKey={({ id }) => id} />
          ) : null}
        </div>
      </PageBody>
      {editing ? (
        <ProtocolDialog
          me={me}
          species={bySpecies}
          protocol={editing === 'new' ? null : editing}
          onClose={() => setEditing(undefined)}
        />
      ) : null}
    </>
  )
}
