import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import {
  AMENDMENT_REASON_MAX,
  AMENDMENT_SECTIONS,
  AMENDMENT_TEXT_MAX,
  type AmendmentList,
  type AmendmentSection,
  amendedNote,
  can,
  type Me,
  NewAmendment,
  type Visit,
} from '@vetora/contracts'
import { Button, Card, Dialog, EmptyState, formatDate, formatTime, Select, TextArea, Timeline, toast } from '@vetora/ui'
import type { TFunction } from 'i18next'
import { type ReactNode, useId, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { patientQuery } from '../api/patients'
import { visitParams, visitQuery } from '../api/visits'
import { uuidv7 } from '../ids'
import { wallClock } from '../time'
import { ChangeProblem, useChanges } from './changes'
import { stacked } from './stacked'

const sectionLabel = (t: TFunction, section: AmendmentSection) =>
  section === 'other' ? t('amendment.other') : t(`visit.section.${section}`)

/** What the section reads as now; an addition belongs to none, so it starts empty. */
const textOf = (visit: Visit, section: AmendmentSection) => (section === 'other' ? '' : amendedNote(visit)[section])

/** Layout glue: the lines a vet broke stay broken. */
const asWritten = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } as const

/**
 * What was said of a completed visit afterwards (#86; spec #83, story 11; CR-1): each amendment with the earlier text,
 * the new one, who, when and why, the newest first; the note above reads as it was last amended. A vet adds one here.
 * Shown once the visit is completed, to the vets and wherever there is one to read.
 */
export function AmendmentsCard({ me, visit }: { me: Me; visit: Visit }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [amending, setAmending] = useState(false)
  const query = visitQuery(me, visit.id)
  const amends = can(me.practice.roles, 'amendVisits')
  const changes = useChanges<AmendmentList>(
    (list) => {
      queryClient.setQueryData(query.queryKey, (known) => known && { ...known, ...list })
      // The patient's page lists the visit by its reason and diagnosis.
      void queryClient.invalidateQueries({ queryKey: patientQuery(me, visit.patient.id).queryKey })
    },
    [409],
  )
  const moment = (instant: string) => {
    const at = wallClock(instant, me.practice.timeZone)
    return `${formatDate(at)}, ${formatTime(at)}`
  }
  if (visit.status !== 'finalised' || (!amends && visit.amendments.length === 0)) return null

  return (
    <Card
      title={t('amendment.list')}
      actions={
        amends ? (
          <Button
            variant="ghost"
            size="sm"
            icon="edit"
            onClick={() => {
              changes.clearProblem()
              setAmending(true)
            }}
          >
            {t('amendment.add')}
          </Button>
        ) : undefined
      }
    >
      {visit.amendments.length === 0 ? (
        <EmptyState size="sm" title={t('empty.amendments.title')} />
      ) : (
        <Timeline
          label={t('amendment.list')}
          items={visit.amendments.toReversed().map((amendment) => ({
            id: amendment.id,
            title: sectionLabel(t, amendment.section),
            date: `${moment(amendment.amendedAt)} · ${amendment.author.displayName}`,
            icon: 'edit',
            detail: (
              <div style={{ ...stacked, gap: 'var(--space-1)' }}>
                <div style={asWritten}>{amendment.newText || t('visit.notRecorded')}</div>
                {amendment.section === 'other' ? null : (
                  <div style={asWritten}>
                    {t('amendment.before')}: {amendment.priorText || t('visit.notRecorded')}
                  </div>
                )}
                <div style={asWritten}>
                  {t('amendment.why')}: {amendment.reason}
                </div>
              </div>
            ),
          }))}
        />
      )}
      {amending ? (
        <AmendmentDialog
          visit={visit}
          sending={changes.sending}
          failed={(onReload) => <ChangeProblem problem={changes.problem} onReload={onReload} />}
          onReload={async () => {
            const latest = await queryClient.fetchQuery({ ...query, staleTime: 0 })
            changes.clearProblem()
            return latest
          }}
          onAmend={(id, body) => {
            const { header, path } = visitParams(me, visit.id)
            return changes.send(() =>
              api.PUT('/api/p/{practiceId}/visits/{visitId}/amendments/{amendmentId}', {
                params: { header, path: { ...path, amendmentId: id } },
                body,
              }),
            )
          }}
          onClose={() => {
            changes.clearProblem()
            setAmending(false)
          }}
        />
      ) : null}
    </Card>
  )
}

type AmendmentDialogProps = {
  visit: Visit
  sending: boolean
  /** Why the last try was not saved, its button calling what it is given. */
  failed: (onReload: () => void) => ReactNode
  /** Reads the visit as it now stands, after a colleague amended the same section first. */
  onReload: () => Promise<Visit>
  /** Amend it under the id, made with the dialog, so a second try amends it once. */
  onAmend: (id: string, amendment: NewAmendment) => Promise<boolean>
  onClose: () => void
}

/**
 * A section, what it says now, and what it should say. The text shown as read stays the one the dialog opened with
 * until the person asks for the latest, so an amendment never follows a text nobody saw; what is typed stays through it.
 */
function AmendmentDialog({ visit, sending, failed, onReload, onAmend, onClose }: AmendmentDialogProps) {
  const { t } = useTranslation()
  const formId = useId()
  const [id, setId] = useState(uuidv7)
  const [read, setRead] = useState(visit)
  const first = textOf(read, 'reasonForVisit')
  const { control, handleSubmit, formState, watch, getValues, setValue } = useForm<NewAmendment>({
    resolver: zodResolver(NewAmendment),
    defaultValues: { section: 'reasonForVisit', priorText: first, newText: first, reason: '' },
  })
  const { section, priorText } = watch()
  const amend = async (amendment: NewAmendment) => {
    if (!(await onAmend(id, amendment))) return
    toast({ title: t('toast.amendment.saved'), status: 'success' })
    onClose()
  }
  /** Show what `next` says in `from`, and start from it unless something else was typed. */
  const show = (next: AmendmentSection, from: Visit) => {
    const text = textOf(from, next)
    const untouched = getValues('newText') === getValues('priorText')
    setValue('priorText', text)
    if (untouched) setValue('newText', text, { shouldValidate: formState.isSubmitted })
  }

  return (
    <Dialog
      open
      size="lg"
      title={t('amendment.add')}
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
      <form id={formId} noValidate style={stacked} onSubmit={handleSubmit(amend)}>
        {failed(() => {
          onReload().then(
            (latest) => {
              setRead(latest)
              // Under the id tried, one whose answer was lost may be there already: what follows is another.
              setId(uuidv7())
              show(getValues('section'), latest)
            },
            // Not read either: the reason stays, and its button.
            () => {},
          )
        })}
        <p style={{ margin: 0 }}>{t('amendment.explain')}</p>
        <Controller
          control={control}
          name="section"
          render={({ field }) => (
            <Select
              label={t('amendment.section')}
              required
              {...field}
              onChange={(event) => {
                field.onChange(event)
                show(event.target.value as AmendmentSection, read)
              }}
              options={AMENDMENT_SECTIONS.map((value) => ({ value, label: sectionLabel(t, value) }))}
            />
          )}
        />
        {section === 'other' ? null : (
          <dl style={{ margin: 0 }}>
            <dt className="vt-label">{t('amendment.now')}</dt>
            {/* The list is frozen with the visit: what it got wrong is said here. */}
            {section === 'diagnosis' && read.diagnoses.length > 0 ? (
              <dd style={{ ...asWritten, margin: 0 }}>{read.diagnoses.map(({ text }) => text).join(', ')}</dd>
            ) : null}
            {section === 'diagnosis' && read.diagnoses.length > 0 && !priorText ? null : (
              <dd style={{ ...asWritten, margin: 0 }}>{priorText || t('visit.notRecorded')}</dd>
            )}
          </dl>
        )}
        <Controller
          control={control}
          name="newText"
          render={({ field, fieldState }) => (
            <TextArea
              label={t('amendment.text')}
              rows={3}
              autoGrow
              maxRows={12}
              maxLength={AMENDMENT_TEXT_MAX}
              {...field}
              error={
                fieldState.error &&
                ((field.value.trim() === '' && priorText.trim() !== '') || section === 'other'
                  ? t('field.amendment.blank')
                  : t('field.amendment.unchanged'))
              }
            />
          )}
        />
        <Controller
          control={control}
          name="reason"
          render={({ field, fieldState }) => (
            <TextArea
              label={t('amendment.reason')}
              hint={t('amendment.reasonHint')}
              required
              rows={2}
              maxLength={AMENDMENT_REASON_MAX}
              {...field}
              error={fieldState.error && t('field.amendment.reason')}
            />
          )}
        />
      </form>
    </Dialog>
  )
}
