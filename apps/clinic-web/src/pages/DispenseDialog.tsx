import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { type Me, NewDispense, type Prescription } from '@vetora/contracts'
import { Banner, Button, Dialog, Skeleton, TextField, toast } from '@vetora/ui'
import { type ReactNode, useEffect, useId, useRef } from 'react'
import { Controller, type FieldError, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { visitInvoiceQuery } from '../api/invoices'
import { practiceParams } from '../api/practice'
import { visitPrescriptionsQuery } from '../api/prescriptions'
import { amountIn, exactNumber, unitAfter } from '../units'
import { ChangeProblem } from './changes'
import { LoadProblem } from './load-problem'
import { BatchSelect, type FieldRefusal, type Lot, quantityError, useMedicineAct } from './medicine-act'
import { type Line, leftToDispense } from './prescription-changes'
import { typedNumber } from './typed-number'

/**
 * The Dispense dialog (#45; spec #41, "Web app"; stories 41 to 53): which batch a line's medicine is handed over from,
 * the one that expires first already chosen, and how much, what is left of the line or as much of it as the batch
 * holds. How it is sent, and what a refusal says under a field, is `medicine-act.tsx`'s; what no field can mend (the
 * invoice issued, the prescription cancelled, nothing left) is said in the fields' place, with nothing to press.
 */

/** Refused by a rule that ends it: the visit's invoice is issued, or the prescription is cancelled. */
const endings: Record<string, 'invoiced' | 'cancelled' | undefined> = {
  'vetora.frozen_record': 'invoiced',
  'vetora.not_dispensable': 'cancelled',
}

type DispenseDialogProps = {
  me: Me
  prescription: Prescription
  line: Line
  /** The medication as the card names it. */
  name: string
  onClose: () => void
}

export function DispenseDialog({ me, prescription, line, name, onClose }: DispenseDialogProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const formId = useId()
  const prescriptionsKey = visitPrescriptionsQuery(me, prescription.visitId).queryKey
  const invoice = useQuery(visitInvoiceQuery(me, prescription.visitId))
  const act = useMedicineAct({
    me,
    visitId: prescription.visitId,
    productId: line.productId,
    send: (dispenseId, body: NewDispense) =>
      api.PUT('/api/p/{practiceId}/prescriptions/{prescriptionId}/lines/{lineId}/dispenses/{dispenseId}', {
        params: {
          ...practiceParams(me),
          path: { practiceId: me.practice.id, prescriptionId: prescription.id, lineId: line.id, dispenseId },
        },
        body,
      }),
    apply: (data) =>
      queryClient.setQueryData(prescriptionsKey, (stored = []) =>
        stored.map((item) => (item.id === data.id ? data : item)),
      ),
    readAgain: () => queryClient.invalidateQueries({ queryKey: prescriptionsKey }),
    endings: Object.keys(endings),
    onDone: () => {
      toast({ title: t('toast.prescription.dispensed'), status: 'success' })
    },
    onClose,
  })
  const { lots, problem } = act

  const left = leftToDispense(line)
  /** Why nothing more can be dispensed here, as the page last read it, or as the last try was refused. */
  const ended = () => {
    if (prescription.status === 'cancelled') return 'cancelled'
    if (left <= 0 && !act.pending) return 'all'
    if (invoice.data?.status === 'issued') return 'invoiced'
    return endings[act.rule ?? '']
  }
  const end = ended()
  // The button pressed goes with the form, or was off while it waited: what is said takes the focus, so the dialog still hears the keyboard.
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (end || problem) bodyRef.current?.focus()
  }, [end, problem])

  let body: ReactNode
  if (lots.data === undefined) {
    body = lots.isError ? <LoadProblem onRetry={() => void lots.refetch()} /> : <Skeleton variant="block" lines={2} />
  } else if (end) {
    body = (
      <Banner status="danger" title={t('error.dispense.title')}>
        {t(`error.dispense.${end}`)}
      </Banner>
    )
  } else if (lots.data.length === 0) {
    body = (
      <Banner status="warning" title={t('empty.batches.title')}>
        {t('empty.batches.body')}
      </Banner>
    )
  } else {
    body = (
      <>
        <ChangeProblem
          problem={problem}
          onReload={async () => {
            await act.refresh()
            bodyRef.current?.focus()
          }}
        />
        <DispenseForm id={formId} line={line} lots={lots.data} onDispense={act.send} />
      </>
    )
  }
  const ready = lots.data !== undefined && lots.data.length > 0 && !end

  return (
    <Dialog
      open
      size="sm"
      title={t('dispense.title')}
      onClose={onClose}
      closeLabel={t('action.close')}
      footer={
        <>
          <Button onClick={onClose}>{ready ? t('action.cancel') : t('action.close')}</Button>
          {ready ? (
            <Button
              variant="primary"
              type="submit"
              form={formId}
              loading={act.pending}
              disabled={problem === 'conflict'}
            >
              {t('dispense.action')}
            </Button>
          ) : null}
        </>
      }
    >
      <p className="body-strong" style={{ marginTop: 0 }}>
        {name}
      </p>
      {line.isControlled ? <p className="caption">{t('controlled.note')}</p> : null}
      <div ref={bodyRef} tabIndex={-1}>
        {body}
      </div>
    </Dialog>
  )
}

/** The form's fields, held to what is left of the line and what the batch chosen holds. */
const dispenseFields = (left: number, lots: Lot[]) =>
  z
    .object({
      lotId: z.string().refine((id) => lots.some((lot) => lot.id === id)),
      quantity: typedNumber.pipe(NewDispense.shape.quantity),
    })
    .superRefine(({ lotId, quantity }, ctx) => {
      const lot = lots.find((item) => item.id === lotId)
      if (quantity > left) ctx.addIssue({ code: 'custom', path: ['quantity'], message: 'left' })
      else if (lot && quantity > lot.onHand) ctx.addIssue({ code: 'custom', path: ['quantity'], message: 'onHand' })
    })
type DispenseInput = z.input<ReturnType<typeof dispenseFields>>

type DispenseFormProps = {
  id: string
  line: Line
  /** At least one. */
  lots: Lot[]
  /** Send it; why a field no longer fits, when that is why it was refused. */
  onDispense: (values: NewDispense) => Promise<FieldRefusal | undefined>
}

function DispenseForm({ id, line, lots, onDispense }: DispenseFormProps) {
  const { t } = useTranslation()
  const formRef = useRef<HTMLFormElement>(null)
  const left = leftToDispense(line)
  /** What is left, or as much of it as the batch holds. */
  const offered = (lot: Lot | undefined) => exactNumber(Math.min(left, lot?.onHand ?? left))
  const { control, handleSubmit, setError, setValue, getValues, clearErrors, trigger, watch } = useForm<
    DispenseInput,
    unknown,
    NewDispense
  >({
    resolver: zodResolver(dispenseFields(left, lots)),
    mode: 'onTouched',
    defaultValues: { lotId: lots[0]?.id ?? '', quantity: offered(lots[0]) },
  })
  const chosen = lots.find((lot) => lot.id === watch('lotId'))
  /** The quantity last filled in: while the field still holds it, it follows the batch. */
  const followed = useRef(getValues('quantity'))

  const errorOf = (error: FieldError | undefined) =>
    // The contract's own ceiling is above any quantity prescribed.
    error?.message === 'left' || error?.type === 'too_big'
      ? t('field.quantityLeft', { amount: amountIn(t, left, line.unit) })
      : quantityError(t, error, chosen, line.unit)

  return (
    <form
      ref={formRef}
      id={id}
      noValidate
      // Layout glue: the fields stacked with the form section's gap.
      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}
      onSubmit={handleSubmit(async (values) => {
        const refusal = await onDispense(values)
        if (!refusal) return
        if (refusal === 'batchGone') setValue('lotId', '')
        else setError('quantity', { type: 'custom', message: refusal })
        const field = refusal === 'batchGone' ? 'lotId' : 'quantity'
        formRef.current?.querySelector<HTMLElement>(`[name="${field}"]`)?.focus()
      })}
    >
      <Controller
        control={control}
        name="lotId"
        render={({ field }) => (
          <BatchSelect
            lots={lots}
            chosen={chosen}
            unit={line.unit}
            name={field.name}
            onChange={(lotId) => {
              field.onChange(lotId)
              if (getValues('quantity') !== followed.current) return void trigger('quantity')
              followed.current = offered(lots.find((lot) => lot.id === lotId))
              setValue('quantity', followed.current)
              clearErrors('quantity')
            }}
            onBlur={field.onBlur}
          />
        )}
      />
      <Controller
        control={control}
        name="quantity"
        render={({ field, fieldState }) => (
          <TextField
            label={t('prescription.quantity')}
            required
            inputMode="decimal"
            autoComplete="off"
            suffix={unitAfter(t, field.value, line.unit)}
            name={field.name}
            value={field.value}
            onChange={field.onChange}
            onBlur={field.onBlur}
            hint={t('dispense.left', { amount: amountIn(t, left, line.unit) })}
            error={errorOf(fieldState.error)}
          />
        )}
      />
    </form>
  )
}
