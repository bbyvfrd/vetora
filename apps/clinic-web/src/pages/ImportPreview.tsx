import { zodResolver } from '@hookform/resolvers/zod'
import {
  type ClientList,
  type ClientListPreview,
  type ClientListRow,
  type DebtListPreview,
  type DebtListRow,
  type Imports,
  leavesOut,
  type Me,
} from '@vetora/contracts'
import {
  Badge,
  Banner,
  Button,
  Card,
  formatCount,
  formatMinorUnits,
  formatNumber,
  Pagination,
  RadioGroup,
  Table,
  type TableColumn,
  TextField,
  toast,
} from '@vetora/ui'
import { useEffect, useId, useRef, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { codeOf, refusalsOf } from '../api/refusals'
import { fullName } from '../names'
import { addedBy } from './import-added'
import { NotSaved } from './own-password'
import { stacked } from './stacked'
import { typedMoney } from './typed-amount'

/** A list as it was sent to be looked at, with what the API said would become of it. */
export type CheckedList = { id: string; fileName: string } & (
  | { kind: 'clients_pets'; language: ClientList['language']; rows: ClientListRow[]; preview: ClientListPreview }
  | { kind: 'debts'; rows: DebtListRow[]; preview: DebtListPreview }
)

type Fate = 'new' | 'known' | 'repeated' | 'out' | 'nothing' | 'debt' | 'added'
type RowProblem = (ClientListPreview | DebtListPreview)['rows'][number]['problems'][number]
/** A row of either kind, as the table shows it. */
type LookedAt = {
  /** The row's number as Excel shows it. */
  number: number
  owner: string
  phone: string
  /** The animal, or what is owed as the list has it. */
  what: string
  about: string
  fate: Fate
  problems: RowProblem[]
  /** Whose debt it would be, where the clinic calls them something else. */
  client: string
}

const FATE_STATUS = {
  new: 'success',
  debt: 'success',
  added: 'success',
  known: 'neutral',
  repeated: 'neutral',
  nothing: 'neutral',
  out: 'danger',
} as const
const PAGE_ROWS = 50

/** A row that is brought in, and had better be looked at. */
const wantsALook = ({ fate, problems }: LookedAt) => fate !== 'out' && problems.length > 0

const joined = (parts: (string | undefined)[], mark: string) => parts.filter(Boolean).join(mark)

/** What becomes of each row, in one shape for both kinds of list. */
function lookedAt(checked: CheckedList, rowNumbers: number[]): LookedAt[] {
  const common = (row: ClientListRow | DebtListRow, index: number, problems: RowProblem[]) => ({
    number: rowNumbers[index] ?? index + 1,
    // As the API reads them: the names of their own columns before one text.
    owner:
      row.lastName || row.firstName
        ? joined([row.lastName, row.firstName, row.patronymic], ' ')
        : (row.ownerName ?? ''),
    phone: row.phone ?? '',
    problems,
  })
  const fateOf = (problems: RowProblem[], otherwise: Fate): Fate => (problems.some(leavesOut) ? 'out' : otherwise)
  if (checked.kind === 'debts') {
    return checked.preview.rows.map(({ debt, client, problems }, index) => {
      const row = checked.rows[index] ?? {}
      const fate = debt === null ? 'nothing' : debt === 'new' ? 'debt' : 'added'
      return {
        ...common(row, index, problems),
        what: row.amount ?? '',
        about: '',
        fate: fateOf(problems, fate),
        client: client ? fullName(client) : '',
      }
    })
  }
  return checked.preview.rows.map(({ owner, patient, problems }, index) => {
    const row = checked.rows[index] ?? {}
    return {
      ...common(row, index, problems),
      what: row.petName ?? '',
      about: joined([row.species, row.breed], ', '),
      fate: fateOf(problems, patient ?? owner ?? 'out'),
      client: '',
    }
  })
}

type ImportPreviewProps = {
  me: Me
  checked: CheckedList
  rowNumbers: number[]
  onImported: (now: Imports) => void
  onClosed: () => void
}

/** What a list would do, row by row, and the button that does it (#109, #111; ADR 0021). */
export function ImportPreview({ me, checked, rowNumbers, onImported, onClosed }: ImportPreviewProps) {
  const { t } = useTranslation()
  const formId = useId()
  const top = useRef<HTMLDivElement>(null)
  const [problem, setProblem] = useState<'save' | 'changed'>()
  const rows = lookedAt(checked, rowNumbers)
  const isDebts = checked.kind === 'debts'
  const { preview } = checked
  const currency = isDebts ? checked.preview.currency : 'AZN'
  const totalMinor = isDebts ? checked.preview.totalMinor : 0
  const adds = preview.clients > 0 || (!isDebts && checked.preview.patients > 0)
  const countRows = (fate: Fate) => rows.filter((row) => row.fate === fate).length
  const rowsText = (count: number) => formatCount(count, t('count.row', { returnObjects: true }))
  const toLookAt = rows.filter(wantsALook).length

  // The preview comes under a long form: it is shown, and read out, as soon as it is there.
  useEffect(() => top.current?.focus(), [])

  const fields = z.object({
    total: isDebts
      ? typedMoney(currency).refine((minor) => minor === totalMinor, { params: { why: 'other' } })
      : z.string().transform(() => 0),
  })
  const { control, handleSubmit, formState, setError } = useForm<
    z.input<typeof fields>,
    unknown,
    z.output<typeof fields>
  >({ resolver: zodResolver(fields), mode: 'onTouched', defaultValues: { total: '' } })

  const send = (total: number) => {
    const { id, fileName } = checked
    const params = { header: practiceParams(me).header, path: { practiceId: me.practice.id, importId: id } }
    return checked.kind === 'debts'
      ? api.PUT('/api/p/{practiceId}/imports/{importId}/debts', {
          params,
          body: { fileName, rows: checked.rows, key: checked.preview.key, totalMinor: total },
        })
      : api.PUT('/api/p/{practiceId}/imports/{importId}/clients', {
          params,
          body: { fileName, rows: checked.rows, key: checked.preview.key, language: checked.language },
        })
  }
  const bring = handleSubmit(async ({ total }) => {
    setProblem(undefined)
    try {
      const { data, error, response } = await send(total)
      if (response.status === 409) {
        if (codeOf(error) === 'vetora.import_closed') return onClosed()
        if (refusalsOf(error).some(({ code }) => code === 'other_total')) return setError('total', { type: 'custom' })
        return setProblem('changed')
      }
      if (!data) return setProblem('save')
      toast({ title: t('toast.import.done'), status: 'success' })
      onImported(data)
    } catch {
      setProblem('save')
    }
  })

  return (
    <div ref={top} tabIndex={-1}>
      <Card title={t('import.preview')} subtitle={t('import.previewNote')} padding="none">
        <div style={{ ...stacked, padding: 'var(--space-4)' }}>
          <div>
            <p>
              <strong>
                {adds
                  ? t('import.adds', {
                      what: addedBy(t, {
                        kind: checked.kind,
                        clients: preview.clients,
                        patients: isDebts ? 0 : checked.preview.patients,
                        breeds: isDebts ? 0 : checked.preview.breeds,
                        debtMinor: totalMinor,
                        currency,
                      }),
                    })
                  : t('import.addsNothing')}
              </strong>
            </p>
            {toLookAt > 0 ? <p>{t('import.toLookAt', { rows: rowsText(toLookAt) })}</p> : null}
            {countRows('known') > 0 ? <p>{t('import.already', { rows: rowsText(countRows('known')) })}</p> : null}
            {countRows('out') > 0 ? (
              <>
                <p>{t('import.leftOut', { rows: rowsText(countRows('out')) })}</p>
                <p className="caption">{t('import.leftOutNote')}</p>
              </>
            ) : null}
          </div>
          {problem === 'changed' ? (
            <Banner status="warning" title={t('error.importChanged.title')}>
              {t('error.importChanged.body')}
            </Banner>
          ) : null}
          {problem === 'save' ? <NotSaved /> : null}
          {adds ? (
            <form id={formId} noValidate style={stacked} onSubmit={bring}>
              {isDebts ? (
                <Controller
                  control={control}
                  name="total"
                  render={({ field, fieldState }) => (
                    <TextField
                      label={t('import.total')}
                      required
                      inputMode="decimal"
                      autoComplete="off"
                      name={field.name}
                      value={field.value}
                      onChange={field.onChange}
                      onBlur={field.onBlur}
                      error={
                        fieldState.error &&
                        (fieldState.error.message === 'not an amount'
                          ? t('field.amount')
                          : t('field.listTotal', { amount: formatMinorUnits(totalMinor, currency) }))
                      }
                    />
                  )}
                />
              ) : null}
              <div>
                <Button
                  variant="primary"
                  type="submit"
                  loading={formState.isSubmitting}
                  disabled={problem === 'changed'}
                >
                  {t('import.bring')}
                </Button>
              </div>
            </form>
          ) : null}
        </div>
        <LookedAtRows rows={rows} isDebts={isDebts} />
      </Card>
    </div>
  )
}

const SHOWN = ['out', 'problems', 'all'] as const

/** The rows of the list: those left out, those brought in with something to look at, or all of them; first the worst there is. */
function LookedAtRows({ rows, isDebts }: { rows: LookedAt[]; isDebts: boolean }) {
  const { t } = useTranslation()
  const rowsOf = {
    out: rows.filter(({ fate }) => fate === 'out'),
    problems: rows.filter(wantsALook),
    all: rows,
  }
  const [shown, setShown] = useState(SHOWN.find((which) => rowsOf[which].length > 0) ?? 'all')
  const [page, setPage] = useState(1)
  const listed = rowsOf[shown]
  const columns: TableColumn<LookedAt>[] = [
    { key: 'number', header: t('import.row'), numeric: true },
    {
      key: 'owner',
      header: t(isDebts ? 'import.client' : 'import.owner'),
      render: ({ owner, phone }) => (
        <>
          {owner}
          <div className="caption">{phone}</div>
        </>
      ),
    },
    {
      key: 'what',
      header: t(isDebts ? 'import.field.amount' : 'import.patient'),
      numeric: isDebts,
      render: ({ what, about }) => (
        <>
          {what}
          {about ? <div className="caption">{about}</div> : null}
        </>
      ),
    },
    {
      key: 'fate',
      header: t('import.result'),
      render: ({ fate, problems, client }) => (
        <>
          <Badge status={FATE_STATUS[fate]}>{t(`import.fate.${fate}`)}</Badge>
          {problems.map(({ field, code }) => (
            <div key={`${field}-${code}`} className="caption">
              {`${t(`import.field.${field}`)}: ${t(`import.problem.${code}`, { name: client })}`}
            </div>
          ))}
        </>
      ),
    },
  ]
  return (
    <>
      <div style={{ padding: 'var(--space-4)' }}>
        <RadioGroup
          label={t('import.show')}
          orientation="horizontal"
          value={shown}
          onChange={(value) => {
            setShown(value as typeof shown)
            setPage(1)
          }}
          options={SHOWN.map((value) => ({
            value,
            label: `${t(`import.shown.${value}`)} (${formatNumber(rowsOf[value].length)})`,
          }))}
        />
      </div>
      <Table
        caption={t('import.preview')}
        columns={columns}
        rows={listed.slice((page - 1) * PAGE_ROWS, page * PAGE_ROWS)}
        rowKey={({ number }) => String(number)}
        emptyText={t('import.noProblems')}
      />
      {listed.length > PAGE_ROWS ? (
        <div style={{ padding: 'var(--space-4)' }}>
          <Pagination
            page={page}
            pageCount={Math.ceil(listed.length / PAGE_ROWS)}
            onChange={setPage}
            label={t('pages.label')}
            previousLabel={t('pages.previous')}
            nextLabel={t('pages.next')}
            pageLabel={(number) => t('pages.page', { number })}
          />
        </div>
      ) : null}
    </>
  )
}
