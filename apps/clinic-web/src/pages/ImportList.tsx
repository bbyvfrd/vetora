import { zodResolver } from '@hookform/resolvers/zod'
import {
  CLIENT_LIST_FIELDS,
  DEBT_LIST_FIELDS,
  IMPORT_CELL_MAX,
  IMPORT_KINDS,
  IMPORT_ROWS_MAX,
  type ImportKind,
  type Imports,
  Language,
  type Me,
} from '@vetora/contracts'
import { languageNames, languages } from '@vetora/i18n'
import { Banner, Button, FormSection, formatCount, RadioGroup, Select } from '@vetora/ui'
import { useRef, useState } from 'react'
import { Controller, useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { practiceParams } from '../api/practice'
import { uuidv7 } from '../ids'
import { columnsOf, type ListField } from '../lists/headings'
import { blankList, LIST_TYPES, type List, type ListedRow, type ListProblem, readList } from '../lists/read-list'
import { type CheckedList, ImportPreview } from './ImportPreview'
import { NotSaved } from './own-password'
import { rowActions, stacked } from './stacked'

const FIELDS: Record<ImportKind, readonly ListField[]> = { clients_pets: CLIENT_LIST_FIELDS, debts: DEBT_LIST_FIELDS }

type ImportListProps = {
  me: Me
  onImported: (now: Imports) => void
  /** Somebody closed the import meanwhile. */
  onClosed: () => void
}

/** A list chosen, its columns named, and looked at before it is brought in (#109, #111). */
export function ImportList({ me, onImported, onClosed }: ImportListProps) {
  const { t } = useTranslation()
  const picker = useRef<HTMLInputElement>(null)
  const [kind, setKind] = useState<ImportKind>('clients_pets')
  const [list, setList] = useState<List>()
  const [problem, setProblem] = useState<ListProblem | 'tooMany'>()
  // Tells one choice of a file from the next, so the columns are guessed anew.
  const [choice, setChoice] = useState(0)
  const most = formatCount(IMPORT_ROWS_MAX, t('count.row', { returnObjects: true }))

  const choose = async (file: File | undefined) => {
    if (!file) return
    const read = await readList(file)
    const refused = typeof read === 'string' ? read : read.rows.length > IMPORT_ROWS_MAX ? 'tooMany' : undefined
    setProblem(refused)
    setList(refused || typeof read === 'string' ? undefined : read)
    setChoice((before) => before + 1)
  }
  const saveBlank = () => {
    // The whole name in one column is for lists that have it so; a new one keeps the names apart.
    const headings = FIELDS[kind].filter((field) => field !== 'ownerName').map((field) => t(`import.field.${field}`))
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blankList(headings))
    link.download = t('import.blankName')
    link.click()
    URL.revokeObjectURL(link.href)
  }

  return (
    <>
      <FormSection layout="side" columns={1} title={t('import.new')} description={t('import.newNote')}>
        <div style={stacked}>
          <RadioGroup
            label={t('import.kind')}
            orientation="horizontal"
            value={kind}
            onChange={(value) => setKind(value as ImportKind)}
            options={IMPORT_KINDS.map((value) => ({ value, label: t(`import.kinds.${value}`) }))}
            hint={kind === 'debts' ? t('import.debtsNote') : undefined}
          />
          {problem ? (
            <Banner status="danger" title={t(`error.list.${problem}.title`)}>
              {t(`error.list.${problem}.body`, { rows: most })}
            </Banner>
          ) : null}
          <p>
            {list
              ? t('import.chosen', {
                  name: list.fileName,
                  rows: formatCount(list.rows.length, t('count.row', { returnObjects: true })),
                })
              : t(kind === 'debts' ? 'import.debtsFileNote' : 'import.fileNote', { rows: most })}
          </p>
          <div style={rowActions}>
            <Button icon="upload" onClick={() => picker.current?.click()}>
              {t(list ? 'import.chooseOther' : 'import.choose')}
            </Button>
            <Button variant="ghost" icon="download" onClick={saveBlank}>
              {t('import.blank')}
            </Button>
            <input
              ref={picker}
              type="file"
              hidden
              aria-label={t('import.choose')}
              accept={LIST_TYPES}
              onChange={(event) => {
                void choose(event.target.files?.[0])
                // The same file, corrected and chosen again, is a new choice.
                event.target.value = ''
              }}
            />
          </div>
        </div>
      </FormSection>
      {list ? (
        <ListColumns
          key={`${kind}-${choice}`}
          me={me}
          kind={kind}
          list={list}
          onImported={(now) => {
            setList(undefined)
            onImported(now)
          }}
          onClosed={onClosed}
        />
      ) : null}
    </>
  )
}

const isNamed = (columns: Partial<Record<ListField, string>>) =>
  Boolean(columns.ownerName || columns.lastName || columns.firstName)

const ColumnFields = z.object({
  language: Language,
  /** Where each field's column stands; blank for a field the list does not have. */
  columns: z.partialRecord(z.enum([...CLIENT_LIST_FIELDS, 'amount']), z.string()),
})
type ColumnValues = z.infer<typeof ColumnFields>

/** A row as it is sent: the text under each field's column. */
const sent = (rows: ListedRow[], columns: ColumnValues['columns']) => {
  const chosen = Object.entries(columns).filter(([, at]) => at !== '')
  return rows.map(({ cells }) =>
    Object.fromEntries(
      chosen.flatMap(([field, at]) => {
        const cell = cells[Number(at)]
        return cell ? [[field, cell.slice(0, IMPORT_CELL_MAX)]] : []
      }),
    ),
  )
}

type ListColumnsProps = ImportListProps & { kind: ImportKind; list: List }

function ListColumns({ me, kind, list, onImported, onClosed }: ListColumnsProps) {
  const { t } = useTranslation()
  const [checked, setChecked] = useState<CheckedList>()
  const [failed, setFailed] = useState(false)
  // Moved on by every change to the form, so an answer to what was asked before it is dropped.
  const asked = useRef(0)
  const forget = () => {
    asked.current += 1
    setChecked(undefined)
  }
  const fields = FIELDS[kind]
  const { control, handleSubmit, formState } = useForm<ColumnValues>({
    resolver: zodResolver(
      ColumnFields.superRefine(({ columns }, ctx) => {
        const need = (path: ListField) =>
          ctx.addIssue({ code: 'custom', path: ['columns', path], message: 'no column says it' })
        if (!isNamed(columns)) need('ownerName')
        if (kind === 'debts' && !columns.amount) need('amount')
      }),
    ),
    defaultValues: {
      language: me.language,
      columns: Object.fromEntries(fields.map((field) => [field, String(columnsOf(list.columns, fields)[field] ?? '')])),
    },
  })
  const columns = useWatch({ control, name: 'columns' })
  const nameOf = ({ at, heading }: List['columns'][number]) => heading || t('import.column', { number: at + 1 })
  const unused = list.columns.filter(({ at }) => !Object.values(columns).includes(String(at)))

  const check = handleSubmit(async (values) => {
    setFailed(false)
    forget()
    const ask = asked.current
    const show = (list: CheckedList) => ask === asked.current && setChecked(list)
    const rows = sent(list.rows, values.columns)
    const params = practiceParams(me)
    // Made with the preview: every try to bring it in sends the same id.
    const made = { id: uuidv7(), fileName: list.fileName.slice(0, 200), rows }
    try {
      if (kind === 'clients_pets') {
        const { language } = values
        const body = { language, rows }
        const { data } = await api.POST('/api/p/{practiceId}/imports/clients/preview', { params, body })
        if (!data) return setFailed(true)
        show({ ...made, kind, language, preview: data })
      } else {
        const { data } = await api.POST('/api/p/{practiceId}/imports/debts/preview', { params, body: { rows } })
        if (!data) return setFailed(true)
        show({ ...made, kind, preview: data })
      }
    } catch {
      setFailed(true)
    }
  })

  return (
    <>
      <form noValidate style={stacked} onSubmit={check}>
        <FormSection title={t('import.columns')} description={t('import.columnsNote')} columns={3}>
          {fields.map((name) => (
            <Controller
              key={name}
              control={control}
              name={`columns.${name}`}
              render={({ field, fieldState }) => {
                const example = list.columns.find(({ at }) => String(at) === field.value)?.example
                return (
                  <Select
                    label={t(`import.field.${name}`)}
                    name={field.name}
                    value={field.value}
                    onBlur={field.onBlur}
                    onChange={(event) => {
                      field.onChange(event)
                      forget()
                    }}
                    options={[
                      { value: '', label: t('import.noColumn') },
                      ...list.columns.map((column) => ({ value: String(column.at), label: nameOf(column) })),
                    ]}
                    hint={
                      example
                        ? t('import.example', { value: example })
                        : name === 'ownerName'
                          ? t('import.fullNameNote')
                          : undefined
                    }
                    error={fieldState.error && t(name === 'amount' ? 'field.listAmount' : 'field.listOwner')}
                  />
                )
              }}
            />
          ))}
          {kind === 'clients_pets' ? (
            <Controller
              control={control}
              name="language"
              render={({ field }) => (
                <Select
                  label={t('import.language')}
                  hint={t('import.languageNote')}
                  name={field.name}
                  value={field.value}
                  onBlur={field.onBlur}
                  onChange={(event) => {
                    field.onChange(event)
                    forget()
                  }}
                  options={languages.map((value) => ({ value, label: languageNames[value] }))}
                />
              )}
            />
          ) : null}
          {unused.length > 0 ? (
            <p className="vt-span-all">{t('import.unused', { columns: unused.map(nameOf).join(', ') })}</p>
          ) : null}
        </FormSection>
        {failed ? <NotSaved /> : null}
        <div style={rowActions}>
          <Button variant={checked ? 'secondary' : 'primary'} type="submit" loading={formState.isSubmitting}>
            {t('import.check')}
          </Button>
        </div>
      </form>
      {checked ? (
        <ImportPreview
          key={checked.id}
          me={me}
          checked={checked}
          rowNumbers={list.rows.map(({ number }) => number)}
          onImported={onImported}
          onClosed={onClosed}
        />
      ) : null}
    </>
  )
}
