import { Link } from '@tanstack/react-router'
import type { Dashboard, ShelfBatch } from '@vetora/contracts'
import { Badge, Card, formatDate, formatMinorUnitsPlain, Table, type TableColumn } from '@vetora/ui'
import { useTranslation } from 'react-i18next'
import { nameOf } from '../products'
import { amountIn } from '../units'

/**
 * The batches of every branch that deserve attention (#114): those that expire soon or have, the first to expire first,
 * and those the stock's cost leaves out, while there are any. A product opens its page, which is of this computer's
 * branch, so one of another branch is only named.
 */
export function DashboardBatches({ data, hereId }: { data: Dashboard; hereId: string | undefined }) {
  const { t, i18n } = useTranslation()
  const { branches, currency, today, expiring, uncosted } = data
  const nameById = new Map(branches.map(({ id, name }) => [id, name]))
  const columns: TableColumn<ShelfBatch>[] = [
    {
      key: 'product',
      header: t('given.product'),
      render: ({ product, branchId }) => {
        const name = nameOf(product, i18n.language)
        return branchId === hereId ? (
          <Link className="vt-link" to="/stock/$productId" params={{ productId: product.id }}>
            {name}
          </Link>
        ) : (
          name
        )
      },
    },
    { key: 'number', header: t('stock.batchNumber') },
    {
      key: 'expiryOn',
      header: t('stock.expiry'),
      render: ({ expiryOn }) => (
        <>
          {formatDate(expiryOn)} {expiryOn < today ? <Badge status="danger">{t('stock.expired')}</Badge> : null}
        </>
      ),
    },
    {
      key: 'place',
      header: t('stock.place'),
      render: ({ branchId, place }) => (branches.length > 1 ? `${nameById.get(branchId)}, ${place}` : place),
    },
    {
      key: 'onHand',
      header: t('register.onHand'),
      numeric: true,
      render: ({ onHand, product }) => amountIn(t, onHand, product.unit),
    },
  ]
  const cost: TableColumn<ShelfBatch> = {
    key: 'costMinor',
    header: t('dashboard.cost'),
    numeric: true,
    render: ({ costMinor }) => (costMinor === null ? '–' : formatMinorUnitsPlain(costMinor, currency, i18n.language)),
  }
  const cut = ({ count, batches }: Dashboard['expiring']) =>
    count > batches.length ? t('dashboard.someShown', { shown: batches.length, count }) : undefined
  return (
    <>
      <Card
        title={t('dashboard.expiring')}
        subtitle={t('dashboard.expiringNote')}
        padding="none"
        footer={cut(expiring)}
      >
        <Table
          caption={t('dashboard.expiring')}
          columns={[...columns, cost]}
          rows={expiring.batches}
          rowKey={({ id }) => id}
          emptyText={t('empty.expiring.title')}
        />
      </Card>
      {uncosted.count > 0 ? (
        <Card
          title={t('dashboard.uncosted')}
          subtitle={t('dashboard.uncostedNote')}
          padding="none"
          footer={cut(uncosted)}
        >
          <Table caption={t('dashboard.uncosted')} columns={columns} rows={uncosted.batches} rowKey={({ id }) => id} />
        </Card>
      ) : null}
    </>
  )
}
