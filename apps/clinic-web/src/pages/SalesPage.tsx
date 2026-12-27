import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { Sales } from '@vetora/contracts'
import {
  Button,
  DatePicker,
  EmptyState,
  FilterBar,
  formatDate,
  formatMinorUnitsPlain,
  formatTime,
  PageBody,
  PageHeader,
  Skeleton,
  Table,
  type TableColumn,
} from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { salesQuery } from '../api/sales'
import { uuidv7 } from '../ids'
import { fullName, nameIn } from '../names'
import { meQuery } from '../session'
import { dayOf, practiceToday, wallClock } from '../time'
import { calendarLabels } from './date-field'
import { InvoiceBadge, stateOf } from './invoice-state'
import { LoadProblem } from './load-problem'

type Row = Sales['sales'][number]

/**
 * Pharmacy, the sales over the counter (#77; spec #75, stories 11 and 12): a day's at the person's location, and before
 * them those not finished, of any day. New sale opens a page of its own (`SalePage.tsx`), and so does a row.
 */
export function SalesPage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { data: me } = useSuspenseQuery(meQuery)
  const { timeZone } = me.practice
  const today = practiceToday(timeZone)
  const [day, setDay] = useState(today)
  // A date typed wrong is not in `day`, which keeps the last good one: nothing is shown until it is mended.
  const [typed, setTyped] = useState(true)
  const whole = typed && day !== ''
  const sales = useQuery({ ...salesQuery(me, day), enabled: whole })
  const rows = whole && !sales.isError ? sales.data?.sales : undefined
  const toSale = (invoiceId: string) => void navigate({ to: '/sales/$invoiceId', params: { invoiceId } })
  /** The time, after its date when it is another day's: a draft left open. */
  const when = (instant: string) => {
    const at = wallClock(instant, timeZone)
    return dayOf(instant, timeZone) === day ? formatTime(at) : `${formatDate(at)}, ${formatTime(at)}`
  }
  const columns: TableColumn<Row>[] = [
    { key: 'at', header: t('till.time'), render: ({ at }) => when(at) },
    { key: 'number', header: t('sale.number'), render: ({ number }) => number },
    {
      key: 'items',
      header: t('stock.products'),
      render: ({ items }) => items.map((names) => nameIn(names, i18n.language)).join(', '),
    },
    {
      key: 'client',
      header: t('visitsToday.client'),
      render: ({ client }) => (client ? fullName(client) : t('sale.nobody')),
    },
    { key: 'by', header: t('sale.soldBy'), render: ({ by }) => by.displayName },
    { key: 'status', header: t('visitsToday.status'), render: (sale) => <InvoiceBadge state={stateOf(sale)} /> },
    {
      key: 'totalMinor',
      header: t('clientAccount.amount'),
      numeric: true,
      render: ({ totalMinor, currency }) => formatMinorUnitsPlain(totalMinor, currency, i18n.language),
    },
  ]
  return (
    <>
      <PageHeader
        title={t('sales.title')}
        actions={
          <Button variant="primary" icon="add" onClick={() => toSale(uuidv7())}>
            {t('sale.new')}
          </Button>
        }
      />
      <PageBody>
        <FilterBar label={t('till.day')}>
          <DatePicker
            label={t('till.day')}
            value={day}
            max={today}
            onChange={setDay}
            labels={calendarLabels(t)}
            invalidMessage={t('field.date', { example: formatDate(today) })}
            onValidityChange={setTyped}
            error={typed && day === '' ? t('field.required') : undefined}
          />
        </FilterBar>
        <section aria-label={t('sales.title')} aria-busy={sales.isFetching || undefined}>
          {sales.isError ? <LoadProblem onRetry={() => void sales.refetch()} /> : null}
          {whole && sales.isPending ? <Skeleton variant="block" lines={4} /> : null}
          {rows?.length === 0 ? <EmptyState icon="sell" title={t('empty.sales.title')} /> : null}
          {rows && rows.length > 0 ? (
            <Table
              caption={t('sales.title')}
              columns={columns}
              rows={rows}
              rowKey={({ id }) => id}
              onRowClick={({ id }) => toSale(id)}
            />
          ) : null}
        </section>
      </PageBody>
    </>
  )
}
