import type { Batch, ProductStock } from '@vetora/contracts'
import { formatDate } from '@vetora/ui'
import { useTranslation } from 'react-i18next'

type MovementProps = Pick<ProductStock['movements'][number], 'kind' | 'delivery'> & { batch: Batch }

/** Why stock moved, from which batch, and the delivery it came with: in the register (#56) and on a product's page (#69). */
export function Movement({ kind, batch, delivery }: MovementProps) {
  const { t } = useTranslation()
  const { supplier, documentNumber } = delivery ?? {}
  const document = [supplier, documentNumber && t('register.deliveryNumber', { number: documentNumber })]
  return (
    <>
      {t(`register.kind.${kind}`)}
      <div className="caption">
        {t('batch.numbered', { number: batch.number })}
        <br />
        {t('batch.expiry', { date: formatDate(batch.expiryOn) })}
      </div>
      {document.some(Boolean) ? <div className="caption">{document.filter(Boolean).join(' · ')}</div> : null}
    </>
  )
}
