import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import type { Imports, Me } from '@vetora/contracts'
import { Banner, Button, Card, formatDate, formatTime, PageBody, Skeleton, Table, type TableColumn } from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { importsQuery } from '../api/settings'
import { meQuery } from '../session'
import { wallClock } from '../time'
import { CloseImportDialog, UndoImportDialog } from './ImportDialogs'
import { ImportList } from './ImportList'
import { addedBy, type MadeImport } from './import-added'
import { LoadProblem } from './load-problem'
import { SettingsPage } from './settings-page'

/**
 * The clinic's own lists (spec #108; #109 to #111): one brought in after a look at what it would do, those brought in
 * before, each taken back whole, until the import is closed.
 */
export function ImportPage() {
  const { t } = useTranslation()
  const { data: me } = useSuspenseQuery(meQuery)
  const queryClient = useQueryClient()
  const imports = useQuery(importsQuery(me))
  const [closing, setClosing] = useState(false)
  const isOpen = imports.data?.closedAt === null
  /** What the API holds takes its place here; every other page asks again. */
  const stands = (now: Imports) => {
    queryClient.setQueryData(importsQuery(me).queryKey, now)
    void queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey !== importsQuery(me).queryKey })
  }
  return (
    <SettingsPage
      tab="import"
      actions={isOpen ? <Button onClick={() => setClosing(true)}>{t('import.close')}</Button> : null}
    >
      <PageBody>
        {imports.isError ? <LoadProblem onRetry={() => void imports.refetch()} /> : null}
        {imports.isPending ? <Skeleton variant="block" lines={4} /> : null}
        {imports.data?.closedAt ? (
          <Banner
            title={t('import.closed', { date: formatDate(wallClock(imports.data.closedAt, me.practice.timeZone)) })}
          >
            {t('import.closedNote')}
          </Banner>
        ) : null}
        {isOpen ? <ImportList me={me} onImported={stands} onClosed={() => void imports.refetch()} /> : null}
        {imports.data ? (
          <Made me={me} imports={imports.data} onChanged={stands} onClosed={() => void imports.refetch()} />
        ) : null}
      </PageBody>
      {closing ? <CloseImportDialog me={me} onChanged={stands} onClose={() => setClosing(false)} /> : null}
    </SettingsPage>
  )
}

type MadeProps = {
  me: Me
  imports: Imports
  onChanged: (now: Imports) => void
  /** Somebody closed the import meanwhile. */
  onClosed: () => void
}

/** The lists brought in, the latest first. */
function Made({ me, imports: { imports, closedAt }, onChanged, onClosed }: MadeProps) {
  const { t } = useTranslation()
  const [undoing, setUndoing] = useState<MadeImport>()
  const at = (instant: string) => {
    const clock = wallClock(instant, me.practice.timeZone)
    return `${formatDate(clock)} ${formatTime(clock)}`
  }
  const columns: TableColumn<MadeImport>[] = [
    {
      key: 'fileName',
      header: t('import.file'),
      render: ({ fileName, kind }) => (
        <>
          {fileName}
          <div className="caption">{t(`import.kinds.${kind}`)}</div>
        </>
      ),
    },
    {
      key: 'importedAt',
      header: t('import.when'),
      render: ({ importedAt, importedBy }) => (
        <>
          {at(importedAt)}
          <div className="caption">{importedBy.displayName}</div>
        </>
      ),
    },
    {
      key: 'added',
      header: t('import.what'),
      render: (made) => (
        <>
          {addedBy(t, made)}
          {made.reverted ? (
            <div className="caption">
              {t('import.undone', { who: made.reverted.by.displayName, when: at(made.reverted.at) })}
            </div>
          ) : null}
        </>
      ),
    },
    ...(closedAt
      ? []
      : [
          {
            key: 'actions',
            header: t('stock.actions'),
            render: (made: MadeImport) =>
              made.reverted ? null : (
                <Button size="sm" aria-label={`${t('import.undo')}: ${made.fileName}`} onClick={() => setUndoing(made)}>
                  {t('import.undo')}
                </Button>
              ),
          },
        ]),
  ]
  return (
    <>
      <Card title={t('import.made')} padding="none">
        <Table
          caption={t('import.made')}
          columns={columns}
          rows={imports}
          rowKey={({ id }) => id}
          emptyText={t('empty.imports.title')}
        />
      </Card>
      {undoing ? (
        <UndoImportDialog
          me={me}
          made={undoing}
          onChanged={onChanged}
          onClosed={onClosed}
          onClose={() => setUndoing(undefined)}
        />
      ) : null}
    </>
  )
}
