import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { type ListedServices, ServiceCategory } from '@vetora/contracts'
import { formatMinorUnitsPlain } from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { listedServicesQuery } from '../api/settings'
import { nameIn } from '../names'
import { meQuery } from '../session'
import { ListedPage } from './listed-page'
import { ServiceDialog } from './ServiceDialog'

export type ListedService = ListedServices['services'][number]

/** The services and what they cost (#105; spec #100, story 11). */
export function PriceListPage() {
  const { t, i18n } = useTranslation()
  const { data: me } = useSuspenseQuery(meQuery)
  const services = useQuery(listedServicesQuery(me))
  /** The service in the dialog; null for a new one, undefined while it is closed. */
  const [edited, setEdited] = useState<ListedService | null>()
  return (
    <>
      <ListedPage
        tab="prices"
        query={services}
        items={services.data?.services}
        nameOf={({ names }) => nameIn(names, i18n.language)}
        groupOf={({ category }) => ServiceCategory.options.indexOf(category)}
        columns={[
          {
            key: 'category',
            header: t('priceList.category'),
            render: ({ category }) => t(`priceList.categories.${category}`),
          },
          {
            key: 'price',
            header: t('priceList.price'),
            numeric: true,
            render: ({ priceMinor, currency }) => formatMinorUnitsPlain(priceMinor, currency),
          },
        ]}
        words={{
          search: t('priceList.searchServices'),
          add: t('priceList.addService'),
          empty: t('empty.services.title'),
        }}
        icon="payments"
        onEdit={setEdited}
      />
      {edited === undefined ? null : <ServiceDialog me={me} service={edited} onClose={() => setEdited(undefined)} />}
    </>
  )
}
