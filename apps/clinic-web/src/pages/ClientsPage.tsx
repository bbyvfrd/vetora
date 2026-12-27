import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { CLIENTS_FOUND_MAX, ClientSearch, type ClientsFound } from '@vetora/contracts'
import {
  compareText,
  EmptyState,
  FilterBar,
  formatNumber,
  formatPhone,
  PageBody,
  PageHeader,
  Skeleton,
  Table,
  TextField,
} from '@vetora/ui'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { clientsQuery } from '../api/accounts'
import { fullName } from '../names'
import { meQuery } from '../session'
import { balanceText } from './balance'
import { LoadProblem } from './load-problem'

/**
 * Clients (#62; spec #59, stories 8 and 18): before anything is typed, the clients who owe, the most first; then those
 * a name or a phone finds, each with their Balance due or Prepayment, a row opening the client's page. The search runs
 * once typing pauses, and the text travels in the request's body, never in an address.
 */

type Row = ClientsFound['clients'][number]

/** How long typing pauses before the search runs. */
const searchAfter = 300

export function ClientsPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { data: me } = useSuspenseQuery(meQuery)
  const [typed, setTyped] = useState('')
  const [text, setText] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setText(typed.trim()), searchAfter)
    return () => clearTimeout(timer)
  }, [typed])
  const clients = useQuery(clientsQuery(me, text))
  // The API answers who owes in the order of the debt, and whom a text finds in the database's order of names.
  const found = clients.data?.clients ?? []
  const rows = text === '' ? found : found.toSorted((a, b) => compareText(fullName(a), fullName(b)))
  const title = text === '' ? t('clients.owing') : t('clients.found')

  const columns = [
    { key: 'client', header: t('visitsToday.client'), render: (row: Row) => fullName(row) },
    { key: 'phone', header: t('client.phone'), render: (row: Row) => row.phone && formatPhone(row.phone) },
    {
      key: 'balance',
      header: t('invoice.balanceDue'),
      numeric: true,
      render: (row: Row) => balanceText(t, row.balance) ?? t('clientAccount.nothingOwed'),
    },
  ]
  return (
    <>
      <PageHeader title={t('clients.title')} />
      <PageBody>
        <FilterBar label={t('clients.search')}>
          <TextField
            type="search"
            label={t('clients.search')}
            autoComplete="off"
            maxLength={ClientSearch.shape.text.maxLength ?? undefined}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </FilterBar>
        <section aria-label={title} aria-busy={clients.isFetching || undefined}>
          <h2>{title}</h2>
          {clients.isError ? <LoadProblem onRetry={() => void clients.refetch()} /> : null}
          {clients.isPending ? <Skeleton variant="block" lines={3} /> : null}
          {clients.data?.clients.length === 0 ? (
            <EmptyState icon="groups" title={text === '' ? t('empty.owing.title') : t('empty.search.title')} />
          ) : null}
          {clients.data && clients.data.clients.length > 0 ? (
            <Table
              caption={title}
              columns={columns}
              rows={rows}
              rowKey={(row: Row) => row.id}
              onRowClick={(row: Row) => void navigate({ to: '/clients/$clientId', params: { clientId: row.id } })}
            />
          ) : null}
          {clients.data?.more ? <p>{t('clients.more', { shown: formatNumber(CLIENTS_FOUND_MAX) })}</p> : null}
        </section>
      </PageBody>
    </>
  )
}
