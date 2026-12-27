import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import { DUE_MARKS, DUE_NOTE_MAX, type DueList, DueMark, type DueMarked, type Me, versionTag } from '@vetora/contracts'
import { Button, Dialog, RadioGroup, TextArea, toast } from '@vetora/ui'
import { useId } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { dueKey } from '../api/due'
import { practiceParams } from '../api/practice'
import { ChangeProblem, useChanges } from './changes'
import { stacked } from './stacked'

type DueOutcomeDialogProps = {
  me: Me
  item: DueList['items'][number]
  /** What the animal is due for, in words. */
  name: string
  onClose: () => void
}

/** What came of calling the owner about something due (#93): said of the item as the list showed it. */
export function DueOutcomeDialog({ me, item, name, onClose }: DueOutcomeDialogProps) {
  const { t } = useTranslation()
  const formId = useId()
  const queryClient = useQueryClient()
  const refresh = () => void queryClient.invalidateQueries({ queryKey: dueKey(me) })
  const changes = useChanges<DueMarked>(refresh, [404, 409, 412])
  const { control, formState, handleSubmit } = useForm<DueMark>({
    resolver: zodResolver(DueMark),
    // One called twice keeps what was noted the first time, to be added to.
    defaultValues: { status: 'contacted', note: item.handled?.note ?? '' },
  })
  const save = async (body: DueMark) => {
    const saved = await changes.send(() =>
      api.PUT('/api/p/{practiceId}/due/{dueItemId}', {
        params: {
          path: { practiceId: me.practice.id, dueItemId: item.id },
          header: { ...practiceParams(me).header, 'if-match': versionTag(item.version) },
        },
        body,
      }),
    )
    if (!saved) return
    toast({ title: t('toast.due.recorded'), status: 'success' })
    onClose()
  }
  return (
    <Dialog
      open
      size="sm"
      title={t('due.record')}
      onClose={onClose}
      closeLabel={t('action.close')}
      dismissible={!formState.isDirty}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            loading={changes.sending}
            disabled={changes.problem === 'conflict'}
          >
            {t('action.save')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate style={stacked} onSubmit={handleSubmit(save)}>
        <ChangeProblem
          problem={changes.problem}
          onReload={() => {
            // A colleague was first: the list says what they did.
            refresh()
            onClose()
          }}
        />
        <p>
          {item.patient.name}: {name}
        </p>
        <Controller
          control={control}
          name="status"
          render={({ field }) => (
            <RadioGroup
              label={t('due.outcome')}
              hint={t('due.leaves')}
              name={field.name}
              value={field.value}
              onChange={field.onChange}
              options={DUE_MARKS.map((value) => ({ value, label: t(`due.mark.${value}`) }))}
            />
          )}
        />
        <Controller
          control={control}
          name="note"
          render={({ field }) => <TextArea label={t('due.note')} rows={3} maxLength={DUE_NOTE_MAX} {...field} />}
        />
      </form>
    </Dialog>
  )
}
