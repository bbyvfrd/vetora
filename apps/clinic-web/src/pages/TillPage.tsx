import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { Me, Till } from '@vetora/contracts'
import {
  Banner,
  Button,
  Card,
  DatePicker,
  DetailList,
  FilterBar,
  formatDate,
  formatMinorUnits,
  formatMinorUnitsPlain,
  formatTime,
  PageBody,
  PageHeader,
  Skeleton,
  Stat,
  StatGroup,
  Table,
  type TableColumn,
} from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { tillQuery } from '../api/till'
import { fullName } from '../names'
import { meQuery } from '../session'
import { dayAfter, dayOf, practiceToday, wallClock } from '../time'
import { CloseDayDialog } from './CloseDayDialog'
import { LoadProblem } from './load-problem'
import { differenceText } from './till-difference'

/**
 * The till (#64; spec #59, stories 15 to 17): what a day took by cash, card and transfer at the person's location, its
 * payments, and Close day, once the cash is counted. A closed day shows who closed it, when, and the difference. Days
 * before today that took money and were never closed are named, each opening its day.
 */
export function TillPage() {
  const { t } = useTranslation()
  const { data: me } = useSuspenseQuery(meQuery)
  const today = practiceToday(me.practice.timeZone)
  const [day, setDay] = useState(today)
  // A date typed wrong is not in `day`, which keeps the last good one: nothing is shown until it is mended.
  const [typed, setTyped] = useState(true)
  // The day as it was read when Close day was pressed: reading it again behind the dialog changes nothing in it.
  const [closing, setClosing] = useState<Till>()
  const whole = typed && day !== ''
  const till = useQuery({ ...tillQuery(me, day), enabled: whole })
  const shown = whole && !till.isError ? till.data : undefined
  const forgotten = shown?.openDays.filter((open) => open !== day) ?? []
  return (
    <>
      <PageHeader
        title={t('till.title')}
        actions={
          shown?.closable && !shown.close ? (
            <Button variant="primary" onClick={() => setClosing(shown)}>
              {t('till.close')}
            </Button>
          ) : undefined
        }
      />
      <PageBody>
        {forgotten.length > 0 ? (
          <Banner status="warning" title={t('till.openDays')}>
            {forgotten.map((open) => (
              <Button key={open} variant="ghost" size="sm" onClick={() => setDay(open)}>
                {formatDate(open)}
              </Button>
            ))}
          </Banner>
        ) : null}
        <FilterBar label={t('till.day')}>
          <DatePicker
            label={t('till.day')}
            value={day}
            // The next day too: money taken once today is closed counts there.
            max={dayAfter(today)}
            onChange={setDay}
            labels={{
              open: t('calendar.open'),
              previousMonth: t('calendar.previousMonth'),
              nextMonth: t('calendar.nextMonth'),
              today: t('calendar.today'),
            }}
            invalidMessage={t('field.date', { example: formatDate(today) })}
            onValidityChange={setTyped}
            error={typed && day === '' ? t('field.required') : undefined}
          />
        </FilterBar>
        <section aria-label={t('till.title')} aria-busy={till.isFetching || undefined}>
          {till.isError ? <LoadProblem onRetry={() => void till.refetch()} /> : null}
          {whole && till.isPending ? <Skeleton variant="block" lines={4} /> : null}
          {shown ? <Day me={me} till={shown} onDay={setDay} /> : null}
        </section>
      </PageBody>
      {closing ? <CloseDayDialog me={me} till={closing} onClose={() => setClosing(undefined)} /> : null}
    </>
  )
}

type Payment = Till['payments'][number]

function Day({ me, till, onDay }: { me: Me; till: Till; onDay: (day: string) => void }) {
  const { t, i18n } = useTranslation()
  const { currency, totals, close } = till
  const { timeZone } = me.practice
  const next = close && till.day === practiceToday(timeZone) ? dayAfter(till.day) : undefined
  const clock = (instant: string) => wallClock(instant, timeZone)
  /** The time, after its date when the payment counts in another day than the one it was taken on. */
  const taken = (instant: string) =>
    dayOf(instant, timeZone) === till.day
      ? formatTime(clock(instant))
      : `${formatDate(clock(instant))}, ${formatTime(clock(instant))}`
  const money = (minor: number) => formatMinorUnits(minor, currency)
  const columns: TableColumn<Payment>[] = [
    { key: 'occurredAt', header: t('till.time'), render: ({ occurredAt }) => taken(occurredAt) },
    {
      key: 'client',
      header: t('visitsToday.client'),
      render: ({ client }) =>
        client && (
          <Link className="vt-link" to="/clients/$clientId" params={{ clientId: client.id }}>
            {fullName(client)}
          </Link>
        ),
    },
    { key: 'method', header: t('payment.method'), render: ({ method }) => t(`payment.${method}`) },
    { key: 'receivedBy', header: t('till.receivedBy'), render: ({ receivedBy }) => receivedBy.displayName },
    {
      key: 'receipt',
      header: t('receipt.number'),
      render: ({ fiscalReceiptNumber }) => fiscalReceiptNumber,
    },
    {
      key: 'amountMinor',
      header: t('clientAccount.amount'),
      numeric: true,
      render: ({ amountMinor }) => formatMinorUnitsPlain(amountMinor, currency, i18n.language),
    },
  ]
  return (
    <>
      <StatGroup label={t('till.totals')}>
        <Stat label={t('payment.cash')} value={money(totals.cashMinor)} />
        <Stat label={t('payment.card')} value={money(totals.cardMinor)} />
        <Stat label={t('payment.transfer')} value={money(totals.transferMinor)} />
      </StatGroup>
      {close ? (
        <Card title={t('till.closed')}>
          <DetailList
            items={[
              { label: t('till.countedCash'), value: money(close.countedCashMinor) },
              { label: t('till.difference'), value: differenceText(t, close.differenceMinor, currency) },
              { label: t('till.closedBy'), value: close.closedBy.displayName },
              {
                label: t('till.closedAt'),
                value: `${formatDate(clock(close.closedAt))}, ${formatTime(clock(close.closedAt))}`,
              },
              ...(close.note ? [{ label: t('till.note'), value: close.note }] : []),
            ]}
          />
          {next ? (
            <Button variant="ghost" onClick={() => onDay(next)}>
              {t('till.next', { day: formatDate(next) })}
            </Button>
          ) : null}
        </Card>
      ) : null}
      <Card title={t('till.payments')} padding="none">
        <Table
          caption={t('till.payments')}
          columns={columns}
          rows={till.payments}
          rowKey={({ id }) => id}
          emptyText={t('empty.till.title')}
        />
      </Card>
    </>
  )
}
