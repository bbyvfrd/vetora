import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { can, type Stock, stockNeeds } from '@vetora/contracts'
import {
  Badge,
  Button,
  compareText,
  EmptyState,
  FilterBar,
  fold,
  formatDate,
  PageBody,
  PageHeader,
  Skeleton,
  Table,
  type TableColumn,
  Tabs,
  TextField,
} from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { stockQuery } from '../api/stock'
import { nameOf } from '../products'
import { meQuery } from '../session'
import { amountIn } from '../units'
import { LoadProblem } from './load-problem'

/**
 * Stock (#69; spec #68, stories 1 to 3): every product with what can be used of it at the branch, its minimum and its
 * nearest expiry; those running low, and those with a batch near its last day or past it, each under a tab of its own.
 * A search finds a product by any of its three names, and a row opens the product's page.
 */

type Row = Stock['products'][number] & { name: string; needs: ReturnType<typeof stockNeeds> }

const views = ['all', 'low', 'expiring'] as const
type View = (typeof views)[number]

/** Whether a product belongs under a tab: nothing left of one with no minimum is no shortage. */
const belongs = ({ needs }: Row, view: View) =>
  view === 'all' || (view === 'low' ? needs.low : needs.expiring || needs.expired)

/** The first day a batch of it is lost; what is past it already comes before all others. */
const lostOn = ({ needs, onHand }: Row) => (needs.expired ? '' : (onHand.nearestExpiry ?? ''))

export function StockPage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { data: me } = useSuspenseQuery(meQuery)
  const stock = useQuery(stockQuery(me))
  const [view, setView] = useState<View>('all')
  const [text, setText] = useState('')

  const { today = '', products = [] } = stock.data ?? {}
  const rows: Row[] = products
    .map((product) => ({ ...product, name: nameOf(product, i18n.language), needs: stockNeeds(product, today) }))
    .toSorted((a, b) => compareText(a.name, b.name))
  const inView = rows.filter((row) => belongs(row, view))
  const wanted = fold(text.trim())
  const found = inView.filter(({ name, names }) => fold([name, ...Object.values(names)].join(' ')).includes(wanted))
  const shown = view === 'expiring' ? found.toSorted((a, b) => lostOn(a).localeCompare(lostOn(b))) : found
  const open = (row: Row) => void navigate({ to: '/stock/$productId', params: { productId: row.id } })

  const columns: TableColumn<Row>[] = [
    { key: 'name', header: t('given.product') },
    {
      key: 'onHand',
      header: t('register.onHand'),
      numeric: true,
      render: ({ onHand, unit }) => amountIn(t, onHand.usable, unit),
    },
    {
      key: 'minimum',
      header: t('stock.minimum'),
      numeric: true,
      render: ({ minimum, unit }) => minimum !== null && amountIn(t, minimum, unit),
    },
    {
      key: 'nearestExpiry',
      header: t('stock.nearestExpiry'),
      render: ({ onHand }) => onHand.nearestExpiry && formatDate(onHand.nearestExpiry),
    },
    { key: 'needs', header: t('stock.state'), render: ({ needs }) => <StockBadges {...needs} /> },
  ]
  return (
    <>
      <PageHeader
        title={t('stock.title')}
        actions={
          can(me.practice.roles, 'keepStock') && (
            <>
              <Button onClick={() => void navigate({ to: '/stock/places' })}>{t('stock.places')}</Button>
              <Button variant="primary" icon="add" onClick={() => void navigate({ to: '/stock/receive' })}>
                {t('stock.receive')}
              </Button>
            </>
          )
        }
      >
        <Tabs
          label={t('stock.products')}
          idPrefix="stock"
          items={views.map((id) => ({
            id,
            label: t(`stock.${id}`),
            count: stock.data && id !== 'all' ? rows.filter((row) => belongs(row, id)).length : undefined,
          }))}
          value={view}
          onChange={(id) => setView(id as View)}
        />
      </PageHeader>
      <PageBody>
        <FilterBar label={t('stock.search')}>
          <TextField
            type="search"
            label={t('stock.search')}
            autoComplete="off"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </FilterBar>
        <div
          role="tabpanel"
          id={`stock-panel-${view}`}
          aria-labelledby={`stock-tab-${view}`}
          aria-busy={stock.isFetching || undefined}
        >
          {stock.isError ? <LoadProblem onRetry={() => void stock.refetch()} /> : null}
          {stock.isPending ? <Skeleton variant="block" lines={3} /> : null}
          {stock.data && shown.length === 0 ? (
            <EmptyState
              icon="inventory_2"
              title={inView.length > 0 ? t('empty.search.title') : t(`empty.stock.${view}.title`)}
              action={
                inView.length > 0 && (
                  <Button icon="close" onClick={() => setText('')}>
                    {t('action.clear')}
                  </Button>
                )
              }
            />
          ) : null}
          {shown.length > 0 ? (
            <Table
              caption={t(`stock.${view}`)}
              columns={columns}
              rows={shown}
              rowKey={({ id }) => id}
              onRowClick={open}
            />
          ) : null}
        </div>
      </PageBody>
    </>
  )
}

/** What deserves attention about a product's stock, in badges. */
export function StockBadges({ low, out, expiring, expired }: Partial<ReturnType<typeof stockNeeds>>) {
  const { t } = useTranslation()
  return (
    <>
      {out ? <Badge status="danger">{t('stock.out')}</Badge> : null}{' '}
      {low && !out ? <Badge status="warning">{t('stock.low')}</Badge> : null}{' '}
      {expired ? <Badge status="danger">{t('stock.expired')}</Badge> : null}{' '}
      {expiring ? <Badge status="warning">{t('stock.expiring')}</Badge> : null}
    </>
  )
}
