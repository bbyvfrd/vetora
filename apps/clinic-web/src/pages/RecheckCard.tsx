import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CalendarDay,
  can,
  DUE_NOTE_MAX,
  type DueItem,
  type Me,
  type RecheckChange,
  type Visit,
  type VisitRecheck,
} from '@vetora/contracts'
import { Button, Card, Dialog, EmptyState, Skeleton, TextField, Timeline, toast } from '@vetora/ui'
import { type ReactNode, useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { recheckQuery } from '../api/due'
import { against } from '../api/patients'
import { visitParams } from '../api/visits'
import { practiceToday } from '../time'
import { ChangeProblem, useChanges } from './changes'
import { DateField } from './date-field'
import { dueLine } from './due-item'
import { LoadProblem } from './load-problem'
import { stacked } from './stacked'

/**
 * The recheck a visit asks for (#93; spec #90, story 10), which puts the animal on the due list: by when and what for,
 * set and changed also once the visit is completed, as a plan is no part of the record.
 */
export function RecheckCard({ me, visit }: { me: Me; visit: Visit }) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const query = recheckQuery(me, visit.id)
  const asked = useQuery(query)
  const [editing, setEditing] = useState(false)
  const changes = useChanges<VisitRecheck>((answer) => queryClient.setQueryData(query.queryKey, answer))
  const writes = can(me.practice.roles, 'recordVitalSignsAndNote')
  const recheck = asked.data?.recheck ?? null
  // Who only reads it needs no word of one that is not there.
  if (!writes && asked.data && !recheck) return null

  const save = async (change: RecheckChange) => {
    const params = visitParams(me, visit.id)
    const saved = await changes.send(() =>
      api.PUT('/api/p/{practiceId}/visits/{visitId}/recheck', {
        params: { ...params, header: recheck ? against(me, recheck.version) : params.header },
        body: change,
      }),
    )
    if (!saved) return
    toast({ title: t(change.recheck ? 'toast.recheck.saved' : 'toast.recheck.removed'), status: 'success' })
    setEditing(false)
  }
  // The card is named after it, so its line is named after what it is for.
  const lineOf = (item: DueItem) => {
    const line = dueLine(t, me, { ...item, recheck: null }, i18n.language)
    return item.recheck?.reason ? { ...line, title: item.recheck.reason } : line
  }
  return (
    <Card
      title={t('recheck.title')}
      actions={
        writes && asked.data ? (
          <Button
            variant="ghost"
            size="sm"
            icon={recheck ? 'edit' : 'add'}
            aria-label={recheck ? `${t('action.edit')}: ${t('recheck.title')}` : undefined}
            onClick={() => {
              changes.clearProblem()
              setEditing(true)
            }}
          >
            {t(recheck ? 'action.edit' : 'recheck.set')}
          </Button>
        ) : undefined
      }
    >
      {asked.isError ? <LoadProblem onRetry={() => void asked.refetch()} /> : null}
      {asked.isPending ? <Skeleton variant="block" lines={2} /> : null}
      {asked.data && !recheck ? <EmptyState size="sm" title={t('empty.recheck.title')} /> : null}
      {recheck ? <Timeline label={t('recheck.title')} items={[lineOf(recheck)]} /> : null}
      {editing ? (
        <RecheckDialog
          recheck={recheck}
          today={practiceToday(me.practice.timeZone)}
          failed={
            <ChangeProblem
              problem={changes.problem}
              onReload={() => {
                changes.clearProblem()
                void asked.refetch()
              }}
            />
          }
          sending={changes.sending}
          onSave={save}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </Card>
  )
}

type RecheckDialogProps = {
  recheck: DueItem | null
  /** The practice's day. */
  today: string
  /** Why the last try was not saved. */
  failed: ReactNode
  sending: boolean
  onSave: (change: RecheckChange) => Promise<void>
  onClose: () => void
}

const Fields = z.object({ dueOn: CalendarDay, reason: z.string().trim() })

function RecheckDialog({ recheck, today, failed, sending, onSave, onClose }: RecheckDialogProps) {
  const { t } = useTranslation()
  const formId = useId()
  const { control, formState, handleSubmit } = useForm<z.infer<typeof Fields>>({
    resolver: zodResolver(Fields),
    mode: 'onTouched',
    defaultValues: { dueOn: recheck?.dueOn ?? '', reason: recheck?.recheck?.reason ?? '' },
  })
  // The day it has can be kept once it is past; a new one is still to come.
  const first = recheck && recheck.dueOn < today ? recheck.dueOn : today
  return (
    <Dialog
      open
      size="sm"
      title={t('recheck.title')}
      onClose={onClose}
      closeLabel={t('action.close')}
      dismissible={!formState.isDirty}
      footer={
        <>
          {recheck ? (
            <Button variant="danger" disabled={sending} onClick={() => void onSave({ recheck: null })}>
              {t('recheck.remove')}
            </Button>
          ) : null}
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={sending}>
            {t('action.save')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate style={stacked} onSubmit={handleSubmit((values) => onSave({ recheck: values }))}>
        {failed}
        <Controller
          control={control}
          name="dueOn"
          render={({ field, fieldState }) => (
            <DateField
              label={t('recheck.dueOn')}
              required
              field={field}
              min={first}
              rangeMessage={t('field.dayPast')}
              error={fieldState.error && t('field.required')}
            />
          )}
        />
        <Controller
          control={control}
          name="reason"
          render={({ field }) => (
            <TextField label={t('recheck.reason')} autoComplete="off" maxLength={DUE_NOTE_MAX} {...field} />
          )}
        />
      </form>
    </Dialog>
  )
}
