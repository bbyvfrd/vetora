import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { can, isExpiring, type Me, MOVEMENTS_SHOWN, type ProductStock, stockNeeds } from '@vetora/contracts'
import {
  Badge,
  Button,
  Card,
  formatDate,
  formatNumber,
  formatTime,
  PageBody,
  PageHeader,
  Skeleton,
  Table,
  type TableColumn,
} from '@vetora/ui'
import { type MouseEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { productStockQuery } from '../api/stock'
import { nameOf } from '../products'
import { meQuery } from '../session'
import { wallClock } from '../time'
import { amountIn } from '../units'
import { type BatchChange, BatchChangeDialog } from './BatchChangeDialog'
import { LoadProblem } from './load-problem'
import { StockBadges } from './StockPage'
import { rowActions, stacked } from './stacked'
import { Movement } from './stock-movement'

/**
 * A product's page (#69; spec #68, stories 4 and 5): what can be used of it at the branch, its batches with what is in
 * each, the first to expire first, and its last movements, the newest first, with who made each and why. Who keeps the
 * stock moves part of a batch or writes it off from here (#71).
 */
export function StockProductPage({ productId }: { productId: string }) {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { data: me } = useSuspenseQuery(meQuery)
  const stock = useQuery(productStockQuery(me, productId))
  const { data } = stock
  const title = data ? nameOf(data.product, i18n.language) : t('given.product')
  const back = {
    label: t('stock.title'),
    href: '/stock',
    onClick: (event: MouseEvent) => {
      event.preventDefault()
      void navigate({ to: '/stock' })
    },
  }
  return (
    <>
      <PageHeader title={title} subtitle={data && <Standing stock={data} />} back={back} />
      <PageBody>
        <section aria-label={title} aria-busy={stock.isFetching || undefined} style={stacked}>
          {stock.isError ? <LoadProblem onRetry={() => void stock.refetch()} /> : null}
          {stock.isError ? null : (
            <>
              <Card title={t('stock.batches')} padding="none">
                {data ? <Batches me={me} stock={data} /> : <Skeleton variant="block" lines={2} />}
              </Card>
              <Card title={t('stock.movements')} padding="none">
                {data ? <Movements me={me} stock={data} /> : <Skeleton variant="block" lines={4} />}
              </Card>
            </>
          )}
        </section>
      </PageBody>
    </>
  )
}

/** What can be used, the minimum, and what deserves attention. */
function Standing({ stock: { today, product, onHand } }: { stock: ProductStock }) {
  const { t } = useTranslation()
  const { minimum, unit } = product
  return (
    <>
      {[
        t('batch.onHand', { amount: amountIn(t, onHand.usable, unit) }),
        minimum !== null && t('stock.minimumIs', { amount: amountIn(t, minimum, unit) }),
      ]
        .filter(Boolean)
        .join(' · ')}{' '}
      <StockBadges {...stockNeeds({ minimum, onHand }, today)} />
    </>
  )
}

type BatchRow = ProductStock['batches'][number]

function Batches({ me, stock: { today, product, batches } }: { me: Me; stock: ProductStock }) {
  const { t } = useTranslation()
  const [changed, setChanged] = useState<{ change: BatchChange; batch: BatchRow }>()
  const button = (change: BatchChange, batch: BatchRow) => (
    <Button
      size="sm"
      aria-label={`${t(`stock.${change}`)}: ${batch.number}, ${batch.place.name}`}
      onClick={() => setChanged({ change, batch })}
    >
      {t(`stock.${change}`)}
    </Button>
  )
  const columns: TableColumn<BatchRow>[] = [
    { key: 'number', header: t('batch.label') },
    { key: 'expiryOn', header: t('stock.expiry'), render: ({ expiryOn }) => formatDate(expiryOn) },
    { key: 'place', header: t('stock.place'), render: ({ place }) => place.name },
    {
      key: 'onHand',
      header: t('register.onHand'),
      numeric: true,
      render: ({ onHand }) => amountIn(t, onHand, product.unit),
    },
    {
      key: 'state',
      header: t('stock.state'),
      render: ({ expiryOn, quarantined }) => (
        <>
          {quarantined ? <Badge>{t('stock.setAside')}</Badge> : null}
          <StockBadges expired={expiryOn < today} expiring={expiryOn >= today && isExpiring(expiryOn, today)} />
        </>
      ),
    },
  ]
  if (can(me.practice.roles, 'keepStock')) {
    columns.push({
      key: 'actions',
      header: t('stock.actions'),
      render: (batch) => (
        <div style={rowActions}>
          {batch.quarantined ? null : button('move', batch)}
          {button('writeOff', batch)}
        </div>
      ),
    })
  }
  return (
    <>
      <Table
        caption={t('stock.batches')}
        columns={columns}
        rows={batches}
        rowKey={({ id }) => id}
        emptyText={t('empty.stock.batches.title')}
      />
      {changed ? (
        <BatchChangeDialog me={me} product={product} {...changed} onClose={() => setChanged(undefined)} />
      ) : null}
    </>
  )
}

type MovementRow = ProductStock['movements'][number]

function Movements({ me, stock: { movements, more } }: { me: Me; stock: ProductStock }) {
  const { t } = useTranslation()
  const columns: TableColumn<MovementRow>[] = [
    {
      key: 'occurredAt',
      header: t('register.date'),
      render: ({ occurredAt }) => {
        const at = wallClock(occurredAt, me.practice.timeZone)
        return (
          <>
            {formatDate(at)}
            <div className="caption">{formatTime(at)}</div>
          </>
        )
      },
    },
    {
      key: 'kind',
      header: t('register.movement'),
      render: (movement) => (
        <>
          <Movement {...movement} />
          {movement.reason ? <div className="caption">{movement.reason}</div> : null}
        </>
      ),
    },
    {
      key: 'quantity',
      header: t('prescription.quantity'),
      numeric: true,
      render: ({ quantity }) => `${quantity > 0 ? '+' : ''}${formatNumber(quantity)}`,
    },
    { key: 'place', header: t('stock.place') },
    { key: 'by', header: t('stock.staff'), render: ({ by }) => by?.displayName },
  ]
  return (
    <>
      <Table
        caption={t('stock.movements')}
        columns={columns}
        rows={movements}
        rowKey={({ id }) => id}
        emptyText={t('empty.stock.movements.title')}
      />
      {more ? <p className="caption">{t('stock.lastShown', { shown: formatNumber(MOVEMENTS_SHOWN) })}</p> : null}
    </>
  )
}
