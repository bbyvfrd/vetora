import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import {
  can,
  DIAGNOSIS_KINDS,
  DIAGNOSIS_TEXT_MAX,
  type DiagnosisList,
  type Me,
  NewDiagnosis,
  type Visit,
} from '@vetora/contracts'
import { Badge, Button, Card, Checkbox, Dialog, EmptyState, RadioGroup, TextField, toast } from '@vetora/ui'
import { useId, useRef, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import type { z } from 'zod'
import { api } from '../api/client'
import { patientQuery } from '../api/patients'
import { visitParams, visitQuery } from '../api/visits'
import { uuidv7 } from '../ids'
import { ChangeProblem, useChanges } from './changes'
import { stacked } from './stacked'

/**
 * What the visit concluded, as a list beside the note's text (#86; spec #83, story 10): each diagnosis preliminary or
 * final, added with or without a problem of the patient's, and taken off while the visit is a draft. Afterwards the
 * list is read only: the database froze it with the visit (CR-1).
 */
export function DiagnosesCard({ me, visit }: { me: Me; visit: Visit }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [adding, setAdding] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const writes = visit.status === 'draft' && can(me.practice.roles, 'recordVitalSignsAndNote')
  const { queryKey } = visitQuery(me, visit.id)
  const changes = useChanges<DiagnosisList>(
    (list) => {
      queryClient.setQueryData(queryKey, (known) => known && { ...known, ...list })
      // The Problem list under it shows the problem a diagnosis opened.
      void queryClient.invalidateQueries({ queryKey: patientQuery(me, visit.patient.id).queryKey })
    },
    [409],
  )
  const reload = () => {
    changes.clearProblem()
    void queryClient.invalidateQueries({ queryKey })
  }
  const params = (diagnosisId: string) => {
    const { header, path } = visitParams(me, visit.id)
    return { header, path: { ...path, diagnosisId } }
  }
  /** The button keeps the focus while it is sent, so it is not disabled: a second press waits for the first. */
  const remove = async (id: string) => {
    if (changes.sending) return
    const removed = await changes.send(() =>
      api.POST('/api/p/{practiceId}/visits/{visitId}/diagnoses/{diagnosisId}/remove', { params: params(id) }),
    )
    // Its line and its button go: the list takes the focus.
    if (removed) listRef.current?.focus()
  }

  return (
    <Card
      title={t('diagnosis.list')}
      actions={
        writes ? (
          <Button
            variant="ghost"
            size="sm"
            icon="add"
            onClick={() => {
              changes.clearProblem()
              setAdding(true)
            }}
          >
            {t('diagnosis.add')}
          </Button>
        ) : undefined
      }
    >
      <div ref={listRef} tabIndex={-1} style={stacked}>
        {adding ? null : <ChangeProblem problem={changes.problem} onReload={reload} />}
        {visit.diagnoses.length === 0 ? (
          <EmptyState size="sm" title={t('empty.diagnoses.title')} />
        ) : (
          <ul aria-label={t('diagnosis.list')} style={{ ...stacked, listStyle: 'none', margin: 0, padding: 0 }}>
            {visit.diagnoses.map(({ id, text, kind }) => (
              <li key={id} style={row}>
                <span style={words}>{text}</span>
                <Badge status={kind === 'working' ? 'info' : 'success'}>{t(`diagnosis.kind.${kind}`)}</Badge>
                {writes ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="close"
                    iconOnly
                    aria-label={`${t('action.remove')}: ${text}`}
                    onClick={() => void remove(id)}
                  >
                    {t('action.remove')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
      {adding && writes ? (
        <DiagnosisDialog
          sending={changes.sending}
          failed={(onReload) => (
            <ChangeProblem
              problem={changes.problem}
              onReload={() => {
                onReload()
                reload()
              }}
            />
          )}
          onAdd={(id, body) =>
            changes.send(() =>
              api.PUT('/api/p/{practiceId}/visits/{visitId}/diagnoses/{diagnosisId}', { params: params(id), body }),
            )
          }
          onClose={() => {
            changes.clearProblem()
            setAdding(false)
          }}
        />
      ) : null}
    </Card>
  )
}

/** Layout glue: a diagnosis, how sure it is, and Remove at the end of the line. */
const row = { display: 'flex', alignItems: 'center', gap: 'var(--space-3)' } as const
const words = { flex: 1, minWidth: 0, overflowWrap: 'anywhere' } as const

type DiagnosisDialogProps = {
  sending: boolean
  /** Why the last try was not saved, its button calling what it is given too. */
  failed: (onReload: () => void) => React.ReactNode
  /** Add it under the id, made with the dialog, so a second try adds it once. */
  onAdd: (id: string, diagnosis: NewDiagnosis) => Promise<boolean>
  onClose: () => void
}

const newIds = () => ({ diagnosis: uuidv7(), problem: uuidv7() })

function DiagnosisDialog({ sending, failed, onAdd, onClose }: DiagnosisDialogProps) {
  const { t } = useTranslation()
  const formId = useId()
  const [ids, setIds] = useState(newIds)
  const { control, handleSubmit, formState, getValues, setValue } = useForm<
    z.input<typeof NewDiagnosis>,
    unknown,
    NewDiagnosis
  >({
    resolver: zodResolver(NewDiagnosis),
    defaultValues: { text: '', kind: 'working', problemId: null },
  })
  const add = async (diagnosis: NewDiagnosis) => {
    if (!(await onAdd(ids.diagnosis, diagnosis))) return
    toast({ title: t('toast.diagnosis.added'), status: 'success' })
    onClose()
  }
  return (
    <Dialog
      open
      title={t('diagnosis.add')}
      onClose={onClose}
      closeLabel={t('action.close')}
      dismissible={!formState.isDirty}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={sending}>
            {t('action.save')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate style={stacked} onSubmit={handleSubmit(add)}>
        {failed(() => {
          // Under the ids tried, one whose answer was lost may be there already: what follows is another.
          const next = newIds()
          setIds(next)
          if (getValues('problemId')) setValue('problemId', next.problem)
        })}
        <Controller
          control={control}
          name="text"
          render={({ field, fieldState }) => (
            <TextField
              label={t('visit.section.diagnosis')}
              required
              autoComplete="off"
              maxLength={DIAGNOSIS_TEXT_MAX}
              {...field}
              error={fieldState.error && t('field.diagnosis')}
            />
          )}
        />
        <Controller
          control={control}
          name="kind"
          render={({ field }) => (
            <RadioGroup
              label={t('diagnosis.kindTitle')}
              orientation="horizontal"
              name={field.name}
              value={field.value}
              onChange={field.onChange}
              options={DIAGNOSIS_KINDS.map((kind) => ({ value: kind, label: t(`diagnosis.kind.${kind}`) }))}
            />
          )}
        />
        <Controller
          control={control}
          name="problemId"
          render={({ field }) => (
            <Checkbox
              label={t('diagnosis.toProblems')}
              name={field.name}
              checked={field.value !== null}
              onChange={(event) => field.onChange(event.target.checked ? ids.problem : null)}
            />
          )}
        />
      </form>
    </Dialog>
  )
}
