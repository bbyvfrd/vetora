import { Banner } from '@vetora/ui'
import { useTranslation } from 'react-i18next'

/** What could not be read, said where it would stand (docs/design.md, "Pages": a failed load is never an empty list). */
export function LoadProblem({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation()
  return (
    <Banner status="danger" title={t('error.load.title')} action={{ label: t('error.load.button'), onClick: onRetry }}>
      {t('error.load.body')}
    </Banner>
  )
}
