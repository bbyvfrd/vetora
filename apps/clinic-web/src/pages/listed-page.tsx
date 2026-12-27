import type { UseQueryResult } from '@tanstack/react-query'
import type { Descriptions } from '@vetora/contracts'
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  FilterBar,
  type IconName,
  PageBody,
  Skeleton,
  Table,
  type TableColumn,
  TextField,
} from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { foundOnList } from './listed-names'
import { LoadProblem } from './load-problem'
import { SettingsPage } from './settings-page'

type Listed = { id: string; names: Descriptions; active: boolean }

type ListedPageProps<Item extends Listed> = {
  tab: 'prices' | 'products'
  query: UseQueryResult<unknown>
  items?: Item[]
  columns: TableColumn<Item>[]
  /** What an entry is called where its buttons name it. */
  nameOf: (item: Item) => string
  groupOf?: (item: Item) => number
  words: { search: string; add: string; empty: string }
  icon: IconName
  /** Open the dialog: on an entry, or null for a new one. */
  onEdit: (item: Item | null) => void
}

/** A tab of the price list, the services or the products (#105, #106): found by name, those off the list when asked for. */
export function ListedPage<Item extends Listed>({
  tab,
  query,
  items,
  columns,
  nameOf,
  groupOf,
  words,
  icon,
  onEdit,
}: ListedPageProps<Item>) {
  const { t, i18n } = useTranslation()
  const [text, setText] = useState('')
  const [withOff, setWithOff] = useState(false)
  const shown = items && foundOnList(items, { text, withOff, language: i18n.language, groupOf })
  const all: TableColumn<Item>[] = [
    {
      key: 'name',
      header: t('priceList.names'),
      render: (item) => (
        <>
          {nameOf(item)} {item.active ? null : <Badge>{t('priceList.off')}</Badge>}
        </>
      ),
    },
    ...columns,
    {
      key: 'actions',
      header: t('stock.actions'),
      render: (item) => (
        <Button size="sm" icon="edit" aria-label={`${t('action.edit')}: ${nameOf(item)}`} onClick={() => onEdit(item)}>
          {t('action.edit')}
        </Button>
      ),
    },
  ]
  return (
    <SettingsPage
      tab={tab}
      actions={
        <Button variant="primary" icon="add" onClick={() => onEdit(null)}>
          {words.add}
        </Button>
      }
    >
      <PageBody>
        <FilterBar label={words.search}>
          <TextField
            type="search"
            label={words.search}
            autoComplete="off"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <Checkbox
            label={t('priceList.showOff')}
            checked={withOff}
            onChange={(event) => setWithOff(event.target.checked)}
          />
        </FilterBar>
        <section aria-label={t(`settings.${tab}`)} aria-busy={query.isFetching || undefined}>
          {query.isError ? <LoadProblem onRetry={() => void query.refetch()} /> : null}
          {query.isPending ? <Skeleton variant="block" lines={4} /> : null}
          {shown?.length === 0 ? (
            <EmptyState
              icon={icon}
              title={text.trim() ? t('empty.search.title') : words.empty}
              action={
                text.trim() ? (
                  <Button icon="close" onClick={() => setText('')}>
                    {t('action.clear')}
                  </Button>
                ) : undefined
              }
            />
          ) : null}
          {shown && shown.length > 0 ? (
            <Table caption={t(`settings.${tab}`)} columns={all} rows={shown} rowKey={({ id }) => id} />
          ) : null}
        </section>
      </PageBody>
    </SettingsPage>
  )
}
