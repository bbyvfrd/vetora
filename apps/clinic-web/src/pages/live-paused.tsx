import type { Me } from '@vetora/contracts'
import { Banner } from '@vetora/ui'
import { useTranslation } from 'react-i18next'
import { useLiveUpdates } from '../live'

/** Keeps the page it stands on up to date, for whoever may see the Schedule, and says so when it cannot (spec #79, story 13). */
export function LivePaused({ me }: { me: Me }) {
  const { t } = useTranslation()
  const paused = useLiveUpdates(me)
  if (!paused) return null
  return (
    <Banner status="warning" title={t('live.title')}>
      {t('live.body')}
    </Banner>
  )
}
