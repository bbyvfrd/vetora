import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  can,
  type Me,
  type PatientProblem,
  PROBLEM_NOTE_MAX,
  PROBLEM_TITLE_MAX,
  ProblemChange,
  type ProblemList,
} from '@vetora/contracts'
import {
  Button,
  Card,
  Dialog,
  EmptyState,
  formatDate,
  Skeleton,
  TextArea,
  TextField,
  Timeline,
  toast,
} from '@vetora/ui'
import { type ReactNode, useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { against, patientParams, patientQuery } from '../api/patients'
import { uuidv7 } from '../ids'
import { wallClock } from '../time'
import { ChangeProblem, useChanges } from './changes'
import { LoadProblem } from './load-problem'
import { stacked } from './stacked'

type ProblemsCardProps = {
  me: Me
  patientId: string
  /** The visit under way, kept with a problem opened or resolved at it; null away from one. */
  visitId: string | null
  footer?: ReactNode
}

/**
 * The Problem list (CR-6; #84; spec #83, story 3): what lasts beyond one visit, the active ones first, on the patient's
 * page and at every visit of theirs. A problem is added, corrected, resolved and opened again here.
 */
export function ProblemsCard({ me, patientId, visitId, footer }: ProblemsCardProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const query = patientQuery(me, patientId)
  const patient = useQuery(query)
  const [editing, setEditing] = useState<PatientProblem | 'new'>()
  const problems = patient.data?.problems
  const keeps = can(me.practice.roles, 'keepProblems')
  const reload = () => queryClient.invalidateQueries({ queryKey: query.queryKey })
  const changes = useChanges<ProblemList>(
    (list) => {
      queryClient.setQueryData(query.queryKey, (known) => known && { ...known, ...list })
    },
    [409, 412],
  )
  const edit = (problem: PatientProblem | 'new') => {
    changes.clearProblem()
    setEditing(problem)
  }
  const day = (instant: string) => formatDate(wallClock(instant, me.practice.timeZone))

  const enter = (problem: PatientProblem, change: ProblemChange) =>
    changes.send(() =>
      api.PUT('/api/p/{practiceId}/patients/{patientId}/problems/{problemId}/entry', {
        params: {
          path: { ...patientParams(me, patientId).path, problemId: problem.id },
          header: against(me, problem.version),
        },
        body: change,
      }),
    )
  /** The button keeps the focus while it is sent, so it is not disabled: a second press waits for the first. */
  const move = (problem: PatientProblem) => {
    if (changes.sending) return
    const { title, note } = problem
    void enter(problem, { title, note, status: problem.status === 'active' ? 'resolved' : 'active', visitId })
  }

  return (
    <Card
      title={t('problem.list')}
      actions={
        keeps ? (
          <Button variant="ghost" size="sm" icon="add" disabled={!problems} onClick={() => edit('new')}>
            {t('problem.add')}
          </Button>
        ) : undefined
      }
      footer={footer}
    >
      <div style={stacked} aria-busy={patient.isPending || undefined}>
        {editing ? null : (
          <ChangeProblem
            problem={changes.problem}
            onReload={() => {
              changes.clearProblem()
              void reload()
            }}
          />
        )}
        {patient.isError ? <LoadProblem onRetry={() => void patient.refetch()} /> : null}
        {patient.isPending ? <Skeleton variant="block" lines={2} /> : null}
        {problems?.length === 0 ? <EmptyState size="sm" title={t('empty.problems.title')} /> : null}
        {problems && problems.length > 0 ? (
          <Timeline
            label={t('problem.list')}
            items={problems.map((problem) => {
              const active = problem.status === 'active'
              return {
                id: problem.id,
                title: problem.title,
                date: problem.resolvedAt
                  ? t('problem.period', { from: day(problem.openedAt), to: day(problem.resolvedAt) })
                  : t('problem.since', { date: day(problem.openedAt) }),
                detail: problem.note,
                status: active ? 'warning' : 'neutral',
                statusLabel: active ? t('problem.active') : t('problem.resolved'),
                icon: active ? 'flag' : undefined,
                action: keeps ? (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`${active ? t('problem.resolve') : t('problem.reopen')}: ${problem.title}`}
                      onClick={() => move(problem)}
                    >
                      {active ? t('problem.resolve') : t('problem.reopen')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon="edit"
                      iconOnly
                      aria-label={`${t('action.edit')}: ${problem.title}`}
                      onClick={() => edit(problem)}
                    >
                      {t('action.edit')}
                    </Button>
                  </>
                ) : undefined,
              }
            })}
          />
        ) : null}
      </div>
      {editing ? (
        <ProblemDialog
          problem={editing === 'new' ? undefined : editing}
          sending={changes.sending}
          failed={
            <ChangeProblem
              problem={changes.problem}
              onReload={() => {
                changes.clearProblem()
                setEditing(undefined)
                void reload()
              }}
            />
          }
          onSave={(id, { title, note }) =>
            editing === 'new'
              ? changes.send(() =>
                  api.PUT('/api/p/{practiceId}/patients/{patientId}/problems/{problemId}', {
                    params: {
                      ...patientParams(me, patientId),
                      path: { ...patientParams(me, patientId).path, problemId: id },
                    },
                    body: { title, note, visitId },
                  }),
                )
              : enter(editing, { title, note, status: editing.status, visitId })
          }
          onClose={() => {
            changes.clearProblem()
            setEditing(undefined)
          }}
        />
      ) : null}
    </Card>
  )
}

const ProblemWords = ProblemChange.pick({ title: true, note: true })
type ProblemWords = Pick<ProblemChange, 'title' | 'note'>

type ProblemDialogProps = {
  /** The problem to correct; left out for a new one. */
  problem?: PatientProblem
  sending: boolean
  /** Why the last try was not saved. */
  failed: ReactNode
  /** Save it under the id: a new problem's is made with the dialog, so a second try adds it once. */
  onSave: (id: string, words: ProblemWords) => Promise<boolean>
  onClose: () => void
}

function ProblemDialog({ problem, sending, failed, onSave, onClose }: ProblemDialogProps) {
  const { t } = useTranslation()
  const formId = useId()
  const [id] = useState(() => problem?.id ?? uuidv7())
  const { control, handleSubmit, formState } = useForm<ProblemWords>({
    resolver: zodResolver(ProblemWords),
    defaultValues: { title: problem?.title ?? '', note: problem?.note ?? '' },
  })
  const save = async (words: ProblemWords) => {
    if (!(await onSave(id, words))) return
    toast({ title: t('toast.problem.saved'), status: 'success' })
    onClose()
  }
  return (
    <Dialog
      open
      title={problem ? t('problem.edit') : t('problem.add')}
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
      <form id={formId} noValidate style={stacked} onSubmit={handleSubmit(save)}>
        {failed}
        <Controller
          control={control}
          name="title"
          render={({ field, fieldState }) => (
            <TextField
              label={t('problem.title')}
              hint={t('problem.titleHint')}
              required
              autoComplete="off"
              maxLength={PROBLEM_TITLE_MAX}
              {...field}
              error={fieldState.error && t('field.problem')}
            />
          )}
        />
        <Controller
          control={control}
          name="note"
          render={({ field }) => (
            <TextArea label={t('problem.note')} rows={3} maxLength={PROBLEM_NOTE_MAX} {...field} />
          )}
        />
      </form>
    </Dialog>
  )
}
