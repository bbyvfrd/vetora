import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { Me } from '@vetora/contracts'
import { Card, Combobox, formatPhone } from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { clientAccountQuery, clientsQuery } from '../api/accounts'
import { fullName } from '../names'
import { balanceText } from './balance'
import { useSettled } from './settled'

type SaleClientCardProps = {
  me: Me
  clientId: string | null
  /** Name another client, or nobody; left out once it can no longer change. */
  onChange?: (clientId: string | null) => void
}

/**
 * Who a sale is to (#76; spec #75): nobody, unless a registered client is found by name or phone. Only a named client can
 * pay part of it. The text travels in the request's body, never in an address.
 */
export function SaleClientCard({ me, clientId, onChange }: SaleClientCardProps) {
  const { t } = useTranslation()
  const [typed, setTyped] = useState('')
  const text = useSettled(typed.trim())
  const found = useQuery({ ...clientsQuery(me, text), enabled: onChange !== undefined && text !== '' })
  const account = useQuery({ ...clientAccountQuery(me, clientId ?? ''), enabled: clientId !== null })
  const client = account.data?.client
  const balance = account.data
    ? balanceText(t, { amountMinor: account.data.balanceMinor, currency: account.data.debt.currency })
    : undefined
  const waiting = typed.trim() !== text || found.isFetching
  return (
    <Card title={t('client.title')}>
      {onChange ? (
        <Combobox
          label={t('clients.search')}
          hint={balance ?? (clientId === null ? t('sale.clientHint') : undefined)}
          options={(found.data?.clients ?? []).map((row) => ({
            value: row.id,
            label: fullName(row),
            description: [row.phone && formatPhone(row.phone), balanceText(t, row.balance)].filter(Boolean).join(' · '),
          }))}
          filter={false}
          loading={typed.trim() !== '' && waiting}
          loadingText={t('sale.searching')}
          emptyText={typed.trim() === '' ? t('sale.typeClient') : t('empty.search.title')}
          clearLabel={t('action.clear')}
          value={clientId}
          valueLabel={client ? fullName(client) : undefined}
          onInputChange={setTyped}
          onChange={onChange}
        />
      ) : client ? (
        <p>
          <Link className="vt-link" to="/clients/$clientId" params={{ clientId: client.id }}>
            {fullName(client)}
          </Link>
          {balance ? ` · ${balance}` : null}
        </p>
      ) : clientId === null ? (
        <p>{t('sale.nobody')}</p>
      ) : null}
    </Card>
  )
}
