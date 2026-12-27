import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { StockPlaces } from '@vetora/contracts'
import { Banner, Button, compareText, PageBody, PageHeader, Skeleton, Table, type TableColumn } from '@vetora/ui'
import { type MouseEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { stockKey, stockPlacesQuery } from '../api/stock'
import { uuidv7 } from '../ids'
import { meQuery } from '../session'
import { LoadProblem } from './load-problem'
import { PlaceDialog } from './PlaceDialog'
import { rowActions, stacked } from './stacked'

type Place = StockPlaces['places'][number]

/**
 * The places this branch keeps stock in (#71; spec #68, story 11): added and renamed, and each counted from here (#72),
 * a count left open going on where it stopped.
 */
export function StockPlacesPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: me } = useSuspenseQuery(meQuery)
  const query = stockPlacesQuery(me)
  const places = useQuery(query)
  const [edited, setEdited] = useState<Place | 'new'>()
  const toCount = (countId: string) => navigate({ to: '/stock/counts/$countId', params: { countId } })

  const start = useMutation({
    /** Open a count, or find the one a colleague opened meanwhile; its id. */
    mutationFn: async (placeId: string): Promise<string> => {
      // A new id each time: a try whose answer was lost is found below as the count that is open, while the id of one
      // that was finished since would lead back to it.
      const countId = uuidv7()
      const { data } = await api.PUT('/api/p/{practiceId}/stock/counts/{countId}', {
        params: { header: practiceParams(me).header, path: { practiceId: me.practice.id, countId } },
        body: { placeId },
      })
      if (data) return data.id
      const open = (await queryClient.fetchQuery(query)).find(({ id }) => id === placeId)?.openCountId
      if (!open) throw new Error('the count was not opened')
      return open
    },
    onSuccess: async (countId) => {
      await toCount(countId)
      void queryClient.invalidateQueries({ queryKey: stockKey(me) })
    },
    // Opened perhaps, with only the answer lost: the list says so.
    onError: () => void places.refetch(),
  })

  const columns: TableColumn<Place>[] = [
    { key: 'name', header: t('stock.placeName') },
    { key: 'kind', header: t('stock.placeKind'), render: ({ kind }) => t(`stock.placeKinds.${kind}`) },
    {
      key: 'actions',
      header: t('stock.actions'),
      render: (place) => (
        <div style={rowActions}>
          <Button
            size="sm"
            icon="edit"
            aria-label={`${t('action.edit')}: ${place.name}`}
            onClick={() => setEdited(place)}
          >
            {t('action.edit')}
          </Button>
          <Button
            size="sm"
            loading={start.isPending && start.variables === place.id}
            aria-label={`${t(place.openCountId ? 'stockCount.continue' : 'stockCount.start')}: ${place.name}`}
            onClick={() => (place.openCountId ? void toCount(place.openCountId) : start.mutate(place.id))}
          >
            {t(place.openCountId ? 'stockCount.continue' : 'stockCount.start')}
          </Button>
        </div>
      ),
    },
  ]
  const here = places.data?.filter((place) => place.here).toSorted((a, b) => compareText(a.name, b.name))
  return (
    <>
      <PageHeader
        title={t('stock.places')}
        back={{
          label: t('stock.title'),
          href: '/stock',
          onClick: (event: MouseEvent) => {
            event.preventDefault()
            void navigate({ to: '/stock' })
          },
        }}
        actions={
          <Button variant="primary" icon="add" onClick={() => setEdited('new')}>
            {t('stock.addPlace')}
          </Button>
        }
      />
      <PageBody>
        <section aria-label={t('stock.places')} aria-busy={places.isFetching || undefined} style={stacked}>
          {start.isError ? (
            <Banner status="danger" title={t('error.save.title')}>
              {t('error.save.body')}
            </Banner>
          ) : null}
          {places.isError ? <LoadProblem onRetry={() => void places.refetch()} /> : null}
          {places.isPending ? <Skeleton variant="block" lines={3} /> : null}
          {here ? <Table caption={t('stock.places')} columns={columns} rows={here} rowKey={({ id }) => id} /> : null}
        </section>
      </PageBody>
      {edited ? (
        <PlaceDialog me={me} place={edited === 'new' ? null : edited} onClose={() => setEdited(undefined)} />
      ) : null}
    </>
  )
}
