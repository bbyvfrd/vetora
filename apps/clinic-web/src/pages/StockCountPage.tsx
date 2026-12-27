import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  Counted,
  countDifference,
  type Me,
  STOCK_QUANTITY_MAX,
  type StockCount,
  type StockCountLine,
  type StockUnit,
} from '@vetora/contracts'
import {
  Badge,
  Banner,
  Button,
  compareText,
  EmptyState,
  FilterBar,
  fold,
  formatDate,
  formatNumber,
  formatTime,
  PageBody,
  PageHeader,
  parseNumber,
  Skeleton,
  Table,
  type TableColumn,
  Tabs,
  TextField,
} from '@vetora/ui'
import type { TFunction } from 'i18next'
import { type KeyboardEvent, type MouseEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { countedKey, stockCountQuery } from '../api/stock'
import { nameOf } from '../products'
import { meQuery } from '../session'
import { wallClock } from '../time'
import { amountIn, unitAfter } from '../units'
import { FinishCountDialog } from './FinishCountDialog'
import { LoadProblem } from './load-problem'
import { stacked } from './stacked'
import { asTyped } from './typed-number'

/**
 * Counting a place (#72; spec #68, stories 12 and 13; ADR 0013): every batch in it, what is on record, what is typed
 * from the shelf, and the difference. Each number is saved as its field is left, so the count goes on over as many
 * sittings as it takes; finishing it writes the differences, and then it can only be read.
 */

type Row = StockCountLine & { name: string; difference: number | null }

const views = ['all', 'left', 'differs'] as const
type View = (typeof views)[number]

const belongs = ({ counted, difference }: Row, view: View) =>
  view === 'all' || (view === 'left' ? counted === null : Boolean(difference))

/** What is typed and not saved yet. */
type Draft = {
  text: string
  problem?: 'invalid' | 'too-big' | 'not-saved'
}
type Drafts = Record<string, Draft | undefined>
type DraftChange = (now: Draft | undefined) => Draft | undefined
/** A number on its way, and the text it was typed as. */
type Sent = { text: string; value: number | null }

export function StockCountPage({ countId }: { countId: string }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { data: me } = useSuspenseQuery(meQuery)
  const count = useQuery(stockCountQuery(me, countId))
  const [finishing, setFinishing] = useState(false)
  const [drafts, setDrafts] = useState<Drafts>({})
  /** The batches a try to finish named, until they are counted again. */
  const [toRecount, setToRecount] = useState<readonly string[]>([])
  const { data } = count
  const isOpen = data?.closed === null
  const title = t('stockCount.title', { place: data?.place.name ?? '…' })
  return (
    <>
      <PageHeader
        title={title}
        subtitle={data && standing(t, me, data)}
        back={{
          label: t('stock.places'),
          href: '/stock/places',
          onClick: (event: MouseEvent) => {
            event.preventDefault()
            void navigate({ to: '/stock/places' })
          },
        }}
        actions={
          isOpen && (
            <Button
              variant="primary"
              onClick={() => {
                setFinishing(true)
                // With what a colleague counted since: the dialog says how many differ.
                void count.refetch()
              }}
            >
              {t('stockCount.finish')}
            </Button>
          )
        }
      />
      <PageBody>
        <section aria-label={title} aria-busy={count.isFetching || undefined} style={stacked}>
          {toRecount.length > 0 && isOpen ? (
            <Banner status="warning" title={t('error.countAgain.title')}>
              {t('error.countAgain.body')}
            </Banner>
          ) : null}
          {data?.closed && Object.values(drafts).some(Boolean) ? (
            <Banner status="warning" title={t('error.countClosed.title')}>
              {t('error.countClosed.body')}
            </Banner>
          ) : null}
          {count.isError ? <LoadProblem onRetry={() => void count.refetch()} /> : null}
          {count.isPending ? <Skeleton variant="block" lines={4} /> : null}
          {data ? (
            <Lines
              me={me}
              count={data}
              drafts={drafts}
              onDraft={(lotId, change) => setDrafts((before) => ({ ...before, [lotId]: change(before[lotId]) }))}
              toRecount={toRecount}
              onCounted={(lotId) => setToRecount((before) => before.filter((id) => id !== lotId))}
            />
          ) : null}
        </section>
      </PageBody>
      {finishing && data ? (
        <FinishCountDialog
          me={me}
          count={data}
          reading={count.isFetching}
          unsaved={Object.values(drafts).some((draft) => draft?.problem)}
          onCountAgain={(lotIds) => {
            setToRecount(lotIds)
            setFinishing(false)
          }}
          onClose={() => setFinishing(false)}
        />
      ) : null}
    </>
  )
}

/** Who started the count and when, and who finished it, with the reason given for its differences. */
function standing(t: TFunction, me: Me, { openedAt, openedBy, closed }: StockCount): string {
  const moment = (at: string, name: string) => {
    const clock = wallClock(at, me.practice.timeZone)
    return { at: `${formatDate(clock)}, ${formatTime(clock)}`, name }
  }
  return [
    t('stockCount.started', moment(openedAt, openedBy.displayName)),
    closed && t('stockCount.finished', moment(closed.at, closed.by.displayName)),
    closed?.reason,
  ]
    .filter(Boolean)
    .join(' · ')
}

type LinesProps = {
  me: Me
  count: StockCount
  drafts: Drafts
  onDraft: (lotId: string, change: DraftChange) => void
  toRecount: readonly string[]
  onCounted: (lotId: string) => void
}

function Lines({ me, count, drafts, onDraft, toRecount, onCounted }: LinesProps) {
  const { t, i18n } = useTranslation()
  const [view, setView] = useState<View>('all')
  const [text, setText] = useState('')
  const isOpen = count.closed === null
  const rows: Row[] = count.lines
    .map((line) => ({ ...line, name: nameOf(line.product, i18n.language), difference: countDifference(line) }))
    .toSorted((a, b) => compareText(a.name, b.name) || a.batch.expiryOn.localeCompare(b.batch.expiryOn))
  const inView = rows.filter((row) => belongs(row, view))
  const wanted = fold(text.trim())
  const shown = inView.filter(({ name, batch, product }) =>
    fold([name, batch.number, ...Object.values(product.names)].join(' ')).includes(wanted),
  )
  const columns: TableColumn<Row>[] = [
    { key: 'name', header: t('given.product') },
    {
      key: 'batch',
      header: t('batch.label'),
      render: ({ batch, quarantined }) => (
        <>
          {batch.number} {quarantined ? <Badge>{t('stock.setAside')}</Badge> : null}
          <div className="caption">{t('batch.expiry', { date: formatDate(batch.expiryOn) })}</div>
        </>
      ),
    },
    {
      key: 'expected',
      header: t('stockCount.expected'),
      numeric: true,
      // What it held when it was counted, which the difference is from; until then, what it holds.
      render: ({ expected, onHand, product }) => amountIn(t, expected ?? onHand, product.unit),
    },
    {
      key: 'counted',
      header: t('stockCount.counted'),
      numeric: !isOpen,
      render: (row) =>
        isOpen ? (
          <CountedField
            key={row.lotId}
            me={me}
            countId={count.id}
            row={row}
            draft={drafts[row.lotId]}
            onDraft={(change) => onDraft(row.lotId, change)}
            isToRecount={toRecount.includes(row.lotId)}
            onCounted={() => onCounted(row.lotId)}
          />
        ) : (
          row.counted !== null && amountIn(t, row.counted, row.product.unit)
        ),
    },
    {
      key: 'difference',
      header: t('till.difference'),
      render: ({ difference, product }) => difference !== null && differenceIn(t, difference, product.unit),
    },
  ]
  return (
    <>
      {isOpen ? <p>{t('stockCount.help')}</p> : null}
      <Tabs
        label={t('stock.batches')}
        idPrefix="count"
        items={views
          .filter((id) => isOpen || id !== 'left')
          .map((id) => ({
            id,
            label: t(`stockCount.${id}`),
            count: id === 'all' ? undefined : rows.filter((row) => belongs(row, id)).length,
          }))}
        value={view}
        onChange={(id) => setView(id as View)}
      />
      <FilterBar label={t('stock.search')}>
        <TextField
          type="search"
          label={t('stock.search')}
          autoComplete="off"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </FilterBar>
      <div role="tabpanel" id={`count-panel-${view}`} aria-labelledby={`count-tab-${view}`}>
        {shown.length > 0 ? (
          <Table caption={t(`stockCount.${view}`)} columns={columns} rows={shown} rowKey={({ lotId }) => lotId} />
        ) : (
          <EmptyState
            icon="inventory_2"
            title={inView.length > 0 ? t('empty.search.title') : t(`empty.stockCount.${view}.title`)}
            action={
              inView.length > 0 && (
                <Button icon="close" onClick={() => setText('')}>
                  {t('action.clear')}
                </Button>
              )
            }
          />
        )}
      </div>
    </>
  )
}

/** What was counted against what is on record: short, over, or no difference, in words. */
function differenceIn(t: TFunction, difference: number, unit: StockUnit): string {
  if (difference === 0) return t('till.match')
  const amount = amountIn(t, Math.abs(difference), unit)
  return difference < 0 ? t('till.short', { amount }) : t('till.over', { amount })
}

type CountedFieldProps = {
  me: Me
  countId: string
  row: Row
  draft: Draft | undefined
  onDraft: (change: DraftChange) => void
  isToRecount: boolean
  onCounted: () => void
}

/**
 * The number typed for one batch, empty for one not counted. What is typed is saved when the field is left, and what is
 * only passed through is not: a number sent again is counted again, against what the batch holds by then (ADR 0013).
 */
function CountedField({ me, countId, row, draft, onDraft, isToRecount, onCounted }: CountedFieldProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { lotId, name, batch, counted, product } = row
  const text = draft?.text ?? asTyped(counted)
  const readAgain = () => queryClient.invalidateQueries({ queryKey: stockCountQuery(me, countId).queryKey })

  const save = useMutation({
    mutationKey: countedKey(countId),
    // One number after another for a batch, so the last typed is the one that stays.
    scope: { id: `counted ${lotId}` },
    mutationFn: async ({ value }: Sent) => {
      const { data } = await api.PUT('/api/p/{practiceId}/stock/counts/{countId}/lines/{lotId}', {
        params: { header: practiceParams(me).header, path: { practiceId: me.practice.id, countId, lotId } },
        body: { counted: value },
      })
      if (!data) throw new Error('the number was not saved')
    },
    onSuccess: async (_, { text: sent }) => {
      await readAgain()
      // What was typed since stays, to be saved in its turn.
      onDraft((now) => (now?.text === sent ? undefined : now))
      onCounted()
    },
    onError: (_, { text: sent }) => {
      onDraft((now) => (now?.text === sent ? { text: sent, problem: 'not-saved' } : now))
      // Finished by a colleague meanwhile, the count shows as one.
      void readAgain()
    },
  })

  const leave = () => {
    if (!draft) return
    const value = draft.text.trim() === '' ? null : (parseNumber(draft.text) ?? Number.NaN)
    if (!Counted.shape.counted.safeParse(value).success) {
      const problem = value !== null && value > STOCK_QUANTITY_MAX ? 'too-big' : 'invalid'
      return onDraft(() => ({ ...draft, problem }))
    }
    save.mutate({ text: draft.text, value })
  }
  const problems = {
    invalid: t('field.counted'),
    'too-big': t('field.quantityMax', { max: formatNumber(STOCK_QUANTITY_MAX) }),
    'not-saved': t('field.notSaved'),
  }
  return (
    <TextField
      id={`counted-${lotId}`}
      label={`${t('stockCount.counted')}: ${name}, ${batch.number}`}
      hideLabel
      size="sm"
      inputMode="decimal"
      autoComplete="off"
      value={text}
      suffix={unitAfter(t, text, product.unit)}
      // Not onChange, which is silent when the same number is typed over itself: that batch was counted again.
      onInput={(event) => {
        const typed = event.currentTarget.value
        onDraft(() => ({ text: typed }))
      }}
      onBlur={leave}
      onKeyDown={(event) => {
        if (event.key === 'Enter') toNext(event)
        // What was typed by mistake is dropped, and the number saved before stands.
        if (event.key === 'Escape') onDraft(() => undefined)
      }}
      error={draft?.problem ? problems[draft.problem] : isToRecount && !draft ? t('field.countAgain') : undefined}
    />
  )
}

/** Enter goes on to the next batch, which leaves and so saves this one; after the last, it only leaves it. */
function toNext(event: KeyboardEvent<HTMLInputElement>) {
  const fields = [...document.querySelectorAll<HTMLInputElement>('input[id^="counted-"]')]
  const next = fields[fields.indexOf(event.currentTarget) + 1]
  if (next) next.focus()
  else event.currentTarget.blur()
}
