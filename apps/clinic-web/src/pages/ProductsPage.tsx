import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import type { ListedProducts } from '@vetora/contracts'
import { Badge, formatMinorUnitsPlain } from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { listedProductsQuery } from '../api/settings'
import { nameOf } from '../products'
import { meQuery } from '../session'
import { ListedPage } from './listed-page'
import { ProductDialog } from './ProductDialog'

export type ListedProduct = ListedProducts['products'][number]

/** The products the clinic keeps, gives, prescribes and sells, with their doses (#106; spec #100, stories 12 and 13). */
export function ProductsPage() {
  const { t, i18n } = useTranslation()
  const { data: me } = useSuspenseQuery(meQuery)
  const products = useQuery(listedProductsQuery(me))
  /** The product in the dialog; null for a new one, undefined while it is closed. */
  const [edited, setEdited] = useState<ListedProduct | null>()
  return (
    <>
      <ListedPage
        tab="products"
        query={products}
        items={products.data?.products}
        nameOf={(product) => nameOf(product, i18n.language)}
        columns={[
          {
            key: 'kind',
            header: t('priceList.kind'),
            render: ({ kind, isControlled }) => (
              <>
                {t(`priceList.kinds.${kind}`)}{' '}
                {isControlled ? <Badge status="warning">{t('controlled.drug')}</Badge> : null}
              </>
            ),
          },
          {
            key: 'unit',
            header: t('priceList.stockUnit'),
            render: ({ stockUnit }) => t(`priceList.units.${stockUnit}`),
          },
          {
            key: 'price',
            header: t('priceList.unitPrice'),
            numeric: true,
            render: ({ priceMinor, currency }) => formatMinorUnitsPlain(priceMinor, currency),
          },
        ]}
        words={{
          search: t('stock.search'),
          add: t('priceList.addProduct'),
          empty: t('empty.stock.all.title'),
        }}
        icon="inventory_2"
        onEdit={setEdited}
      />
      {edited === undefined ? null : <ProductDialog me={me} product={edited} onClose={() => setEdited(undefined)} />}
    </>
  )
}
