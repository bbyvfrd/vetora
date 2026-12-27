import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { Dashboard, Period } from '@vetora/contracts'
import {
  Button,
  Card,
  FilterBar,
  formatDate,
  formatMinorUnits,
  formatMinorUnitsPlain,
  PageBody,
  PageHeader,
  Skeleton,
  Stat,
  StatGroup,
  Table,
  type TableColumn,
} from '@vetora/ui'
import { type ReactNode, useId } from 'react'
import { useTranslation } from 'react-i18next'
import { dashboardQuery } from '../api/dashboard'
import { useLocationOf } from '../api/practice'
import { meQuery } from '../session'
import { daysAfter, monthOf, practiceToday, weekOf } from '../time'
import { DashboardBatches } from './DashboardBatches'
import { DashboardInvoices, totalOf } from './DashboardInvoices'
import { LoadProblem } from './load-problem'
import { stacked } from './stacked'

/**
 * Dashboard, the owner's daily view (spec #113, ADR 0022): what every branch invoiced and was paid in the period, then
 * what clients owe and what the stock cost, which are about now whatever the period, and the batches that need
 * attention. The invoices behind the revenue open under it (#115).
 */

type Branch = Dashboard['branches'][number]

export const presets = ['today', 'yesterday', 'week', 'month'] as const
export type Preset = (typeof presets)[number]

/**
 * The days a preset stands for. A week and a month run to their end, since what is taken after a day was closed counts in
 * the next one, which may be to come.
 */
export function periodOf(preset: Preset, today: string): Period {
  const yesterday = daysAfter(today, -1)
  const [monday = today, sunday = today] = [weekOf(today)[0], weekOf(today)[6]]
  return {
    today: { from: today, to: today },
    yesterday: { from: yesterday, to: yesterday },
    week: { from: monday, to: sunday },
    month: monthOf(today),
  }[preset]
}

const daysOf = ({ from, to }: Period) => (from === to ? formatDate(from) : `${formatDate(from)} – ${formatDate(to)}`)
const paidIn = ({ payments: { cashMinor, cardMinor, transferMinor } }: Branch) => cashMinor + cardMinor + transferMinor

type DashboardPageProps = {
  preset: Preset
  /** Whether the invoices behind the revenue are open. */
  open: boolean
  /** Both are kept in the address, so that Back from an invoice finds the page as it was. */
  onShow: (shown: { preset: Preset; open: boolean }) => void
}

export function DashboardPage({ preset, open, onShow }: DashboardPageProps) {
  const { t } = useTranslation()
  const { data: me } = useSuspenseQuery(meQuery)
  const here = useLocationOf(me)
  const invoicesId = useId()
  const today = practiceToday(me.practice.timeZone)
  const figures = useQuery(dashboardQuery(me, periodOf(preset, today)))
  const { data } = figures
  const toggle = () => {
    // The list is read now, so the figures it has to come to are read again beside it.
    if (!open) void figures.refetch()
    onShow({ preset, open: !open })
  }

  return (
    <>
      <PageHeader title={t('dashboard.title')} subtitle={`${me.practice.name} · ${formatDate(today)}`} />
      <PageBody>
        <FilterBar label={t('dashboard.period')}>
          {/* biome-ignore lint/a11y/useSemanticElements: the design system's button group; a fieldset draws a frame. */}
          <div className="vt-btn-group" role="group" aria-label={t('dashboard.period')}>
            {presets.map((value) => (
              <Button key={value} aria-pressed={value === preset} onClick={() => onShow({ preset: value, open })}>
                {t(`dashboard.periods.${value}`)}
              </Button>
            ))}
          </div>
        </FilterBar>
        {figures.isError ? <LoadProblem onRetry={() => void figures.refetch()} /> : null}
        {figures.isPending ? <Skeleton variant="block" lines={6} /> : null}
        {data && !figures.isError ? (
          <>
            {/* A new period keeps the last one's figures until its own are here: the days under them say whose they are. */}
            <Headline data={data} />
            <section
              aria-label={t('dashboard.period')}
              aria-busy={figures.isPlaceholderData || undefined}
              style={stacked}
            >
              <PeriodTables data={data} open={open} invoicesId={invoicesId} onToggle={toggle}>
                <DashboardInvoices id={invoicesId} me={me} data={data} />
              </PeriodTables>
            </section>
            <section aria-label={t('dashboard.now')} style={stacked}>
              <TablesNow data={data} />
              <DashboardBatches data={data} hereId={here?.id} />
            </section>
          </>
        ) : null}
      </PageBody>
    </>
  )
}

const sumOf = (amounts: number[]) => amounts.reduce((sum, amount) => sum + amount, 0)

/** The four figures the page is opened for, each with what it is about: the days, or now. */
function Headline({ data: { period, branches, currency, debt } }: { data: Dashboard }) {
  const { t } = useTranslation()
  const figure = (label: string, amount: number, when: string) => (
    <Stat label={label} value={formatMinorUnits(amount, currency)} delta={{ text: when, direction: 'flat' }} />
  )
  const during = daysOf(period)
  const now = t('dashboard.now')
  return (
    <StatGroup label={t('dashboard.inAll')}>
      {figure(t('dashboard.revenue'), sumOf(branches.map(({ revenue }) => totalOf(revenue))), during)}
      {figure(t('dashboard.payments'), sumOf(branches.map(paidIn)), during)}
      {figure(t('dashboard.debt'), debt.totalMinor, now)}
      {figure(t('dashboard.stock'), sumOf(branches.map(({ stock }) => stock.costMinor)), now)}
    </StatGroup>
  )
}

type Row = { id: string; name: string; amounts: number[] }
/** The row that adds the others up. */
const ALL = 'all'
/** What a cell says, stronger in that row. */
const cell = (id: string, text: string) => (id === ALL ? <strong>{text}</strong> : text)

/** The branches a row each, and all of them together under them when there are several. */
function BranchTable({ caption, data, headers, amountsOf }: BranchTableProps) {
  const { t, i18n } = useTranslation()
  const rows: Row[] = data.branches.map((branch) => ({ id: branch.id, name: branch.name, amounts: amountsOf(branch) }))
  const all = headers.map((_, index) => sumOf(rows.map(({ amounts }) => amounts[index] ?? 0)))
  const columns: TableColumn<Row>[] = [
    { key: 'name', header: t('dashboard.branch'), render: ({ id, name }) => cell(id, name) },
    ...headers.map((header, index) => ({
      key: String(index),
      header,
      numeric: true,
      render: ({ id, amounts }: Row) =>
        cell(id, formatMinorUnitsPlain(amounts[index] ?? 0, data.currency, i18n.language)),
    })),
  ]
  return (
    <Table
      caption={caption}
      columns={columns}
      rows={rows.length > 1 ? [...rows, { id: ALL, name: t('dashboard.allBranches'), amounts: all }] : rows}
      rowKey={({ id }) => id}
    />
  )
}
type BranchTableProps = {
  caption: string
  data: Dashboard
  headers: string[]
  amountsOf: (branch: Branch) => number[]
}

type PeriodTablesProps = {
  data: Dashboard
  open: boolean
  invoicesId: string
  onToggle: () => void
  /** The invoices, shown under the revenue while they are open. */
  children: ReactNode
}

/** What was invoiced and what was paid in the period. */
function PeriodTables({ data, open, invoicesId, onToggle, children }: PeriodTablesProps) {
  const { t } = useTranslation()
  return (
    <>
      <Card
        title={t('dashboard.revenue')}
        subtitle={t('dashboard.revenueNote')}
        padding="none"
        actions={
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={open}
            aria-controls={open ? invoicesId : undefined}
            onClick={onToggle}
          >
            {t(open ? 'dashboard.hideInvoices' : 'dashboard.showInvoices')}
          </Button>
        }
      >
        <BranchTable
          caption={t('dashboard.revenue')}
          data={data}
          headers={[t('dashboard.services'), t('dashboard.medicines'), t('stock.products'), t('invoice.total')]}
          amountsOf={({ revenue }) => [
            revenue.servicesMinor,
            revenue.medicinesMinor,
            revenue.productsMinor,
            totalOf(revenue),
          ]}
        />
      </Card>
      {open ? children : null}
      <Card
        title={t('dashboard.payments')}
        subtitle={t('dashboard.paymentsNote')}
        padding="none"
        footer={
          <Link className="vt-link" to="/till">
            {t('dashboard.toTill')}
          </Link>
        }
      >
        <BranchTable
          caption={t('dashboard.payments')}
          data={data}
          headers={[t('payment.cash'), t('payment.card'), t('payment.transfer'), t('invoice.total')]}
          amountsOf={(branch) => [
            branch.payments.cashMinor,
            branch.payments.cardMinor,
            branch.payments.transferMinor,
            paidIn(branch),
          ]}
        />
      </Card>
    </>
  )
}

/** What clients owe and what the stock cost, now. */
function TablesNow({ data }: { data: Dashboard }) {
  const { t, i18n } = useTranslation()
  const { branches, currency, debt } = data
  // What belongs to no branch has a row while there is any, so that the rows always come to the total.
  const owed = [
    ...branches.map(({ id, name, unpaidMinor }) => ({
      id,
      name: t('dashboard.unpaid', { branch: name }),
      amount: unpaidMinor,
    })),
    ...(debt.openingMinor > 0 ? [{ id: 'opening', name: t('dashboard.opening'), amount: debt.openingMinor }] : []),
    ...(debt.heldMinor > 0 ? [{ id: 'held', name: t('dashboard.held'), amount: -debt.heldMinor }] : []),
  ]
  const columns: TableColumn<(typeof owed)[number]>[] = [
    { key: 'name', header: t('dashboard.source'), render: ({ id, name }) => cell(id, name) },
    {
      key: 'amount',
      header: t('dashboard.owed'),
      numeric: true,
      render: ({ id, amount }) => cell(id, formatMinorUnitsPlain(amount, currency, i18n.language)),
    },
  ]
  return (
    <>
      <Card
        title={t('dashboard.debt')}
        subtitle={debt.clients > 0 ? t('dashboard.debtOf', { clients: debt.clients }) : t('clientAccount.nothingOwed')}
        padding="none"
        footer={
          <Link className="vt-link" to="/clients">
            {t('dashboard.toClients')}
          </Link>
        }
      >
        <Table
          caption={t('dashboard.debt')}
          columns={columns}
          rows={owed.length > 1 ? [...owed, { id: ALL, name: t('invoice.total'), amount: debt.totalMinor }] : owed}
          rowKey={({ id }) => id}
        />
      </Card>
      <Card
        title={t('dashboard.stock')}
        subtitle={t('dashboard.stockNote')}
        padding="none"
        footer={
          <Link className="vt-link" to="/stock">
            {t('dashboard.toStock')}
          </Link>
        }
      >
        <BranchTable
          caption={t('dashboard.stock')}
          data={data}
          headers={[t('dashboard.cost'), t('dashboard.expiredPart')]}
          amountsOf={({ stock }) => [stock.costMinor, stock.expiredMinor]}
        />
      </Card>
    </>
  )
}
