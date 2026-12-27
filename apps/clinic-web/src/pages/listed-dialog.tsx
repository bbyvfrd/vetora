import { Button, Dialog, Switch, toast } from '@vetora/ui'
import { type FormEventHandler, type ReactNode, useId, useState } from 'react'
import { type Control, Controller, type FieldPath, type FieldValues, type UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import type { z } from 'zod'
import { uuidv7 } from '../ids'
import { ChangeProblem, useChanges } from './changes'
import { markTakenNames, type typedNames } from './listed-names'
import { stacked } from './stacked'

/** The dialog a service and a product of the price list are written in (#105, #106). */

type ListedEntryOptions<List, Typed extends FieldValues> = {
  /** The id of the entry to change; undefined for a new one. */
  id?: string
  form: Pick<UseFormReturn<Typed>, 'setError'>
  /** Takes the list as a change left it. */
  onAnswer: (answer: List) => void
  /** Reads the list as it now stands. */
  onReload: () => void
  onClose: () => void
  /** Said when it is saved. */
  saved: string
}

/** Saves an entry: a name already on the list goes to its field, anything else to the banner; saved, the dialog closes. */
export function useListedEntry<List, Typed extends FieldValues & { names: z.input<typeof typedNames> }>({
  id: changedId,
  form,
  onAnswer,
  onReload,
  onClose,
  saved,
}: ListedEntryOptions<List, Typed>) {
  const [id, setId] = useState(() => changedId ?? uuidv7())
  const changes = useChanges<List>(onAnswer, [404, 409, 412])
  const send = async (request: () => Promise<{ data?: List; error?: unknown; response: Response }>) => {
    let refusal: unknown
    const done = await changes.send(async () => {
      const answer = await request()
      refusal = answer.error
      return answer
    })
    if (done) {
      toast({ title: saved, status: 'success' })
      onClose()
    } else if (markTakenNames(refusal, form.setError)) changes.clearProblem()
  }
  const reload = () => {
    onReload()
    changes.clearProblem()
    // A new one keeps what is typed, under another id; a changed one is opened again as it now stands.
    if (changedId) onClose()
    else setId(uuidv7())
  }
  return { id, send, reload, sending: changes.sending, problem: changes.problem }
}

type ListedDialogProps = {
  title: string
  entry: Pick<ReturnType<typeof useListedEntry>, 'problem' | 'reload' | 'sending'>
  /** Something is typed: only a button closes it. */
  dirty: boolean
  onSubmit: FormEventHandler
  onClose: () => void
  children: ReactNode
}

export function ListedDialog({ title, entry, dirty, onSubmit, onClose, children }: ListedDialogProps) {
  const { t } = useTranslation()
  const formId = useId()
  return (
    <Dialog
      open
      size="lg"
      title={title}
      onClose={onClose}
      closeLabel={t('action.close')}
      dismissible={!dirty}
      footer={
        <>
          <Button onClick={onClose}>{t('action.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={entry.sending}>
            {t('action.save')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate style={stacked} onSubmit={onSubmit}>
        <ChangeProblem problem={entry.problem} onReload={entry.reload} />
        {children}
      </form>
    </Dialog>
  )
}

/** Whether an entry is on the list: taken off, it is offered nowhere and stays where it was used. */
export function OnListField<Fields extends FieldValues>({
  control,
  name,
}: {
  control: Control<Fields, unknown, unknown & FieldValues>
  name: FieldPath<Fields>
}) {
  const { t } = useTranslation()
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <Switch
          className="vt-span-all"
          label={t('priceList.onList')}
          hint={t('priceList.onListHint')}
          name={field.name}
          checked={field.value}
          onChange={(event) => field.onChange(event.target.checked)}
        />
      )}
    />
  )
}
