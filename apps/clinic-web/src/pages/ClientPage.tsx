import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { type AccountEntry, type ClientAccount, type ClientRecord, can, type Me } from '@vetora/contracts'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  formatDate,
  formatMinorUnits,
  formatMinorUnitsPlain,
  formatPhone,
  formatTime,
  PageBody,
  PageHeader,
  Skeleton,
  Table,
  type TableColumn,
} from '@vetora/ui'
import { type MouseEvent, type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { clientAccountQuery } from '../api/accounts'
import { clientQuery } from '../api/patients'
import { fullName, nameIn } from '../names'
import { meQuery } from '../session'
import { wallClock } from '../time'
import { balanceText } from './balance'
import { EditClientDialog } from './EditClientDialog'
import { FiscalReceiptDialog } from './FiscalReceiptDialog'
import { LoadProblem } from './load-problem'
import { RefundDialog, refundable } from './RefundDialog'
import { TakePaymentDialog } from './TakePaymentDialog'

/**
 * A client's page (#62; spec #59, stories 9 to 11): what they owe or paid ahead, the invoices not paid in full, and the
 * whole account, the newest entry first, each with what they owed after it (BL-6). Take payment settles the oldest
 * invoices with no visit open; a payment's fiscal receipt number is recorded or corrected on its entry (BL-4), and a manager or a receptionist
 * refunds it there (#63). An
 * invoice opens its visit, or the sale it is. Their animals are listed, each opening its page, and their name, phone and
 * language are corrected here (#85).
 */
export function ClientPage({ clientId }: { clientId: string }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { data: me } = useSuspenseQuery(meQuery)
  const account = useQuery(clientAccountQuery(me, clientId))
  const registered = useQuery(clientQuery(me, clientId))
  const [open, setOpen] = useState<'payment' | 'details'>()
  const { data } = account
  const close = () => setOpen(undefined)
  const back = {
    label: t('clients.title'),
    href: '/clients',
    onClick: (event: MouseEvent) => {
      event.preventDefault()
      void navigate({ to: '/clients' })
    },
  }
  return (
    <>
      <PageHeader
        title={data ? fullName(data.client) : t('visitsToday.client')}
        subtitle={data && <Standing account={data} />}
        back={back}
        actions={
          data && (
            <>
              {can(me.practice.roles, 'registerClientsAndPatients') ? (
                <Button icon="edit" disabled={!registered.data} onClick={() => setOpen('details')}>
                  {t('action.edit')}
                </Button>
              ) : null}
              <Button variant="primary" icon="payments" onClick={() => setOpen('payment')}>
                {t('payment.take')}
              </Button>
            </>
          )
        }
      />
      <PageBody>
        {account.isError ? <LoadProblem onRetry={() => void account.refetch()} /> : null}
        {account.isPending ? <Skeleton variant="block" lines={4} /> : null}
        {registered.isError && !account.isError ? <LoadProblem onRetry={() => void registered.refetch()} /> : null}
        {registered.data ? <Patients patients={registered.data.patients} /> : null}
        {data ? <Entries me={me} clientId={clientId} account={data} /> : null}
      </PageBody>
      {open === 'payment' ? <TakePaymentDialog me={me} clientId={clientId} onClose={close} /> : null}
      {open === 'details' && registered.data ? (
        <EditClientDialog me={me} client={registered.data} onClose={close} />
      ) : null}
    </>
  )
}

/** The animals they own today, the dead too. */
function Patients({ patients }: { patients: ClientRecord['patients'] }) {
  const { t, i18n } = useTranslation()
  return (
    <Card title={t('client.patients')}>
      {patients.length === 0 ? <EmptyState size="sm" icon="pets" title={t('empty.clientPatients.title')} /> : null}
      {patients.map(({ id, name, species, lifeStatus }) => (
        <p key={id}>
          <Link className="vt-link" to="/patients/$patientId" params={{ patientId: id }}>
            {name}
          </Link>
          {` · ${nameIn(species, i18n.language)} `}
          {lifeStatus === 'deceased' ? <Badge>{t('patient.deceased')}</Badge> : null}
        </p>
      ))}
    </Card>
  )
}

/** The phone, what they owe or paid ahead, and beside it what they paid of an invoice being corrected. */
function Standing({ account: { client, balanceMinor, debt } }: { account: ClientAccount }) {
  const { t } = useTranslation()
  const heldMinor = debt.held.reduce((sum, { amountMinor }) => sum + amountMinor, 0)
  const balance = balanceText(t, { amountMinor: balanceMinor + heldMinor, currency: debt.currency })
  return [
    client.phone && formatPhone(client.phone),
    balance ?? t('clientAccount.nothingOwed'),
    heldMinor > 0 && t('balance.held', { amount: formatMinorUnits(heldMinor, debt.currency) }),
  ]
    .filter(Boolean)
    .join(' · ')
}

type InvoiceLinkProps = { invoiceId: string; visitId: string | null; children: ReactNode }

/** An invoice's words, opening its visit, or the sale it is (#77). */
function InvoiceLink({ invoiceId, visitId, children }: InvoiceLinkProps) {
  return visitId ? (
    <Link className="vt-link" to="/visits/$visitId" params={{ visitId }}>
      {children}
    </Link>
  ) : (
    <Link className="vt-link" to="/sales/$invoiceId" params={{ invoiceId }}>
      {children}
    </Link>
  )
}

type Unpaid = ClientAccount['debt']['unpaid'][number]
type Paid = NonNullable<AccountEntry['payment']>

function Entries({ me, clientId, account }: { me: Me; clientId: string; account: ClientAccount }) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const [recording, setRecording] = useState<Paid>()
  const [refundingId, setRefundingId] = useState<string>()
  // As the account has it now, not as it was when the dialog opened.
  const refunding = account.entries.find((entry) => entry.payment && entry.payment.id === refundingId)?.payment
  const { currency } = account.debt
  const plain = (minor: number) => formatMinorUnitsPlain(minor, currency, i18n.language)
  const clock = (instant: string) => wallClock(instant, me.practice.timeZone)

  const unpaid: TableColumn<Unpaid>[] = [
    {
      key: 'number',
      header: t('clientAccount.invoice'),
      render: ({ number, invoiceId, visitId }) =>
        invoiceId === null ? (
          t('clientAccount.kind.opening_balance')
        ) : (
          <InvoiceLink invoiceId={invoiceId} visitId={visitId}>
            {t('invoice.numbered', { number })}
          </InvoiceLink>
        ),
    },
    { key: 'issuedAt', header: t('clientAccount.date'), render: ({ issuedAt }) => formatDate(clock(issuedAt)) },
    {
      key: 'remainderMinor',
      header: t('clientAccount.owed'),
      numeric: true,
      render: ({ remainderMinor }) => plain(remainderMinor),
    },
  ]
  const entries: TableColumn<AccountEntry>[] = [
    {
      key: 'occurredAt',
      header: t('clientAccount.date'),
      render: ({ occurredAt }) => (
        <>
          {formatDate(clock(occurredAt))}
          <div className="caption">{formatTime(clock(occurredAt))}</div>
        </>
      ),
    },
    {
      key: 'kind',
      header: t('clientAccount.entry'),
      render: (entry) => (
        <Entry
          entry={entry}
          onReceipt={setRecording}
          onRefund={can(me.practice.roles, 'refundPayments') ? setRefundingId : undefined}
        />
      ),
    },
    {
      key: 'amountMinor',
      header: t('clientAccount.amount'),
      numeric: true,
      render: ({ amountMinor }) => `${amountMinor > 0 ? '+' : ''}${plain(amountMinor)}`,
    },
    {
      key: 'balanceAfterMinor',
      header: t('clientAccount.owed'),
      numeric: true,
      render: ({ balanceAfterMinor }) =>
        balanceAfterMinor < 0
          ? t('balance.prepayment', { amount: formatMinorUnits(-balanceAfterMinor, currency) })
          : plain(balanceAfterMinor),
    },
  ]
  return (
    <>
      <Card title={t('clientAccount.unpaid')} padding="none">
        <Table
          caption={t('clientAccount.unpaid')}
          columns={unpaid}
          rows={account.debt.unpaid}
          rowKey={({ invoiceId }) => invoiceId ?? 'opening'}
          emptyText={t('empty.unpaid.title')}
        />
      </Card>
      <Card title={t('clientAccount.entries')} padding="none">
        <Table
          caption={t('clientAccount.entries')}
          columns={entries}
          rows={account.entries.toReversed()}
          rowKey={({ id }) => id}
          emptyText={t('empty.clientAccount.title')}
        />
      </Card>
      {recording ? (
        <FiscalReceiptDialog
          me={me}
          paymentId={recording.id}
          standing={recording.fiscalReceipt}
          onChanged={() => void queryClient.invalidateQueries({ queryKey: clientAccountQuery(me, clientId).queryKey })}
          onClose={() => setRecording(undefined)}
        />
      ) : null}
      {refunding ? (
        <RefundDialog me={me} account={account} payment={refunding} onClose={() => setRefundingId(undefined)} />
      ) : null}
    </>
  )
}

type EntryProps = {
  entry: AccountEntry
  onReceipt: (payment: Paid) => void
  /** Refund the payment of this id; left out for whoever may not. */
  onRefund?: (paymentId: string) => void
}

/** What moved the balance: an invoice, or a payment with its method, who took it and its fiscal receipt; and why. */
function Entry({ entry, onReceipt, onRefund }: EntryProps) {
  const { t } = useTranslation()
  const { kind, invoice, payment } = entry
  const number = invoice?.number ?? ''
  if (kind === 'charge') {
    return (
      invoice && (
        <InvoiceLink invoiceId={invoice.id} visitId={invoice.visitId}>
          {t('invoice.numbered', { number })}
        </InvoiceLink>
      )
    )
  }
  return (
    <>
      {t(`clientAccount.kind.${kind}`, { number })}
      {entry.reason ? <div className="caption">{entry.reason}</div> : null}
      {payment ? (
        <>
          <div className="caption">
            {[
              t(`payment.${payment.method}`),
              payment.receivedBy.displayName,
              ...(payment.fiscalReceipt ? [t('receipt.numbered', { number: payment.fiscalReceipt.number })] : []),
            ].join(' · ')}
          </div>
          <Button variant="ghost" size="sm" onClick={() => onReceipt(payment)}>
            {payment.fiscalReceipt ? t('receipt.correct') : t('receipt.add')}
          </Button>
          {onRefund && refundable(payment) > 0 ? (
            <Button variant="ghost" size="sm" onClick={() => onRefund(payment.id)}>
              {t('refund.open')}
            </Button>
          ) : null}
        </>
      ) : null}
    </>
  )
}
