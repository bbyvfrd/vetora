import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { Dashboard, Me, Revenue, RevenueEntries } from '@vetora/contracts'
import { Card, formatDate, formatMinorUnitsPlain, formatTime, Skeleton, Table, type TableColumn } from '@vetora/ui'
import { useTranslation } from 'react-i18next'
import { revenueQuery } from '../api/dashboard'
import { fullName } from '../names'
import { wallClock } from '../time'
import { InvoiceBadge } from './invoice-state'
import { LoadProblem } from './load-problem'

type Entry = RevenueEntries['entries'][number]

export const totalOf = ({ servicesMinor, medicinesMinor, productsMinor }: Revenue) =>
  servicesMinor + medicinesMinor + productsMinor

type DashboardInvoicesProps = {
  id: string
  me: Me
  /** The figures above the list, whose days it is of. */
  data: Pick<Dashboard, 'period' | 'branches' | 'currency'>
}

/**
 * The invoices a period's revenue is made of (#115), the newest first: each opens the visit or the sale it is for, and
 * one corrected takes its amount off on the day it was.
 */
export function DashboardInvoices({ id, me, data: { period, branches, currency } }: DashboardInvoicesProps) {
  const { t, i18n } = useTranslation()
  const { data, isError, isPending, isPlaceholderData, refetch } = useQuery(revenueQuery(me, period))
  const nameById = new Map(branches.map((branch) => [branch.id, branch.name]))
  const amount = (key: string, header: string, of: (entry: Entry) => number): TableColumn<Entry> => ({
    key,
    header,
    numeric: true,
    render: (entry) => formatMinorUnitsPlain(of(entry), currency, i18n.language),
  })
  const columns: TableColumn<Entry>[] = [
    {
      key: 'occurredAt',
      header: t('till.time'),
      render: ({ occurredAt }) => {
        const at = wallClock(occurredAt, me.practice.timeZone)
        return period.from === period.to ? formatTime(at) : `${formatDate(at)}, ${formatTime(at)}`
      },
    },
    {
      key: 'invoice',
      header: t('sale.number'),
      render: ({ kind, invoice: { id: invoiceId, number, visitId } }) => (
        <>
          {visitId ? (
            <Link className="vt-link" to="/visits/$visitId" params={{ visitId }}>
              {number}
            </Link>
          ) : (
            <Link className="vt-link" to="/sales/$invoiceId" params={{ invoiceId }}>
              {number}
            </Link>
          )}{' '}
          {kind === 'charge_reversal' ? <InvoiceBadge state="void" /> : null}
        </>
      ),
    },
    {
      key: 'client',
      header: t('visitsToday.client'),
      render: ({ client }) => (client ? fullName(client) : t('sale.nobody')),
    },
    ...(branches.length > 1
      ? [{ key: 'branch', header: t('dashboard.branch'), render: ({ branchId }: Entry) => nameById.get(branchId) }]
      : []),
    amount('services', t('dashboard.services'), ({ servicesMinor }) => servicesMinor),
    amount('medicines', t('dashboard.medicines'), ({ medicinesMinor }) => medicinesMinor),
    amount('products', t('stock.products'), ({ productsMinor }) => productsMinor),
    amount('total', t('invoice.total'), totalOf),
  ]
  return (
    <div id={id} aria-busy={isPending || isPlaceholderData || undefined}>
      <Card
        title={t('dashboard.invoices')}
        padding={data && !isError ? 'none' : 'md'}
        footer={data?.more ? t('dashboard.lastInvoices', { shown: data.entries.length }) : undefined}
      >
        {isError ? <LoadProblem onRetry={() => void refetch()} /> : null}
        {isPending ? <Skeleton variant="block" lines={3} /> : null}
        {data && !isError ? (
          <Table
            caption={t('dashboard.invoices')}
            columns={columns}
            rows={data.entries}
            rowKey={(entry) => entry.id}
            emptyText={t('empty.revenue.title')}
          />
        ) : null}
      </Card>
    </div>
  )
}
