import { hashKey, useQueryClient } from '@tanstack/react-query'
import { type ErrorComponentProps, useRouter } from '@tanstack/react-router'
import { Banner, PageBody } from '@vetora/ui'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { meQuery, Unanswered } from '../session'
import { LoadProblem } from './load-problem'

/**
 * What stands in the place of a page that broke (#118), every page's unless it says otherwise (src/router.ts): the
 * frame around it stays, and what broke it was reported (src/sentry.ts).
 */
export function PageFailed({ error, reset }: ErrorComponentProps) {
  const { t } = useTranslation()
  const router = useRouter()
  const queryClient = useQueryClient()
  // An answer the page cannot show would break it again, here and when somebody comes back to it: what no other part of
  // the page still shows is asked anew, all but who is signed in.
  useEffect(() => {
    queryClient.removeQueries({
      type: 'inactive',
      predicate: ({ queryHash }) => queryHash !== hashKey(meQuery.queryKey),
    })
  }, [queryClient])
  const again = () => {
    reset()
    void router.invalidate()
  }
  return (
    <PageBody>
      {error instanceof Unanswered ? (
        <LoadProblem onRetry={again} />
      ) : (
        <Banner
          status="danger"
          title={t('error.page.title')}
          action={{ label: t('error.load.button'), onClick: again }}
        >
          {t('error.page.body')}
        </Banner>
      )}
    </PageBody>
  )
}
