import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type Me, NewDispense, type Prescription, type UsableLots } from '@vetora/contracts'
import { Banner, Button, Dialog, formatDate, Select, Skeleton, TextField, toast } from '@vetora/ui'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { Controller, type FieldError, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { visitInvoiceQuery } from '../api/invoices'
import { practiceParams } from '../api/practice'
import { usableLotsQuery, visitPrescriptionsQuery } from '../api/prescriptions'
import { visitsTodayQuery } from '../api/visits'
import { uuidv7 } from '../ids'
import { amountIn, exactNumber, unitAfter } from '../units'
import { ChangeProblem, type Problem } from './changes'
import { type Line, leftToDispense } from './prescription-changes'
import { typedNumber } from './typed-number'

/**
 * The Dispense dialog (#45; spec #41, "Web app"; stories 41 to 53): which batch a line's medicine is handed over from,
 * the one that expires first already chosen, and how much, what is left of the line or as much of it as the batch
 * holds. A dispense's id is made once, when the dialog opens, so a retry changes nothing. Each refusal says what to
 * do: a quantity or a batch that no longer fits is said under its field, against what the page has just read again;
 * what no field can mend (the invoice issued, the prescription cancelled, nothing left) is said above them, with
 * nothing to press. After an act, and after a refusal, the prescriptions, the batches and the invoice are read again.
 */

type Lot = UsableLots['lots'][number]

/** Refused by a rule a field can mend: more than is left, more than the batch holds, or a batch no longer usable. */
type FieldRefusal = 'left' | 'onHand' | 'batchGone'
const fieldRefusals: Record<string, FieldRefusal | undefined> = {
  'vetora.more_than_prescribed': 'left',
  'vetora.stock_below_zero': 'onHand',
  'vetora.lot_not_usable': 'batchGone',
}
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
  const [dispenseId, setDispenseId] = useState(uuidv7)
  const [problem, setProblem] = useState<Problem>()
  const lotsQuery = usableLotsQuery(me, line.productId)
  const lots = useQuery(lotsQuery)
  const prescriptionsKey = visitPrescriptionsQuery(me, prescription.visitId).queryKey
  const invoice = useQuery(visitInvoiceQuery(me, prescription.visitId))

  const readAgain = () =>
    Promise.all(
      [lotsQuery.queryKey, prescriptionsKey, visitInvoiceQuery(me, prescription.visitId).queryKey].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    )

  const dispense = useMutation({
    /** Whether it was dispensed, or the rule that refused it; none is named when an earlier try went through as it was then. */
    mutationFn: async (body: NewDispense): Promise<{ dispensed: boolean; rule?: string }> => {
      const { data, error, response } = await api.PUT(
        '/api/p/{practiceId}/prescriptions/{prescriptionId}/lines/{lineId}/dispenses/{dispenseId}',
        {
          params: {
            ...practiceParams(me),
            path: { practiceId: me.practice.id, prescriptionId: prescription.id, lineId: line.id, dispenseId },
          },
          body,
        },
      )
      if (data) {
        queryClient.setQueryData(prescriptionsKey, (stored = []) =>
          stored.map((item) => (item.id === data.id ? data : item)),
        )
      } else if (response.status !== 409) throw new Error(`dispense answered ${response.status}`)
      // Read before the dialog answers: the invoice has a line more, and a refusal is worded by what stands now.
      await readAgain()
      return { dispensed: data !== undefined, rule: (error as { code?: string } | undefined)?.code }
    },
    onSuccess: ({ dispensed, rule = '' }) => {
      if (!dispensed) {
        if (!fieldRefusals[rule] && !endings[rule]) setProblem('conflict')
        return
      }
      toast({ title: t('toast.prescription.dispensed'), status: 'success' })
      void queryClient.invalidateQueries({ queryKey: visitsTodayQuery(me).queryKey })
      onClose()
    },
    onError: () => {
      setProblem('save')
      // Its answer may be all that was lost: what is left, here and when the dialog is opened again, is read afresh.
      void readAgain()
    },
  })

  const left = leftToDispense(line)
  /** Why nothing more can be dispensed here, as the page last read it, or as the last try was refused. */
  const ended = () => {
    if (prescription.status === 'cancelled') return 'cancelled'
    if (left <= 0 && !dispense.isPending) return 'all'
    if (invoice.data?.status === 'issued') return 'invoiced'
    return endings[dispense.data?.rule ?? '']
  }
  const end = ended()
  // The button pressed goes with the form, or was off while it waited: what is said takes the focus, so the dialog still hears the keyboard.
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (end || problem) bodyRef.current?.focus()
  }, [end, problem])

  let body: ReactNode
  if (lots.data === undefined) {
    body = lots.isError ? (
      <Banner
        status="danger"
        title={t('error.load.title')}
        action={{ label: t('error.load.button'), onClick: () => void lots.refetch() }}
      >
        {t('error.load.body')}
      </Banner>
    ) : (
      <Skeleton variant="block" lines={2} />
    )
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
            await readAgain()
            // What the earlier try dispensed stands: what is typed now is another one.
            setDispenseId(uuidv7())
            setProblem(undefined)
            bodyRef.current?.focus()
          }}
        />
        <DispenseForm
          id={formId}
          line={line}
          lots={lots.data}
          onDispense={async (values) => {
            setProblem(undefined)
            const outcome = await dispense.mutateAsync(values).catch(() => undefined)
            const refusal = fieldRefusals[outcome?.rule ?? '']
            // Emptied meanwhile, a batch is not offered any more: another is chosen, not a smaller quantity.
            const offered = queryClient.getQueryData(lotsQuery.queryKey)?.some((lot) => lot.id === values.lotId)
            return refusal === 'onHand' && !offered ? 'batchGone' : refusal
          }}
        />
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
              loading={dispense.isPending}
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
  const { control, handleSubmit, setError, setValue, getFieldState, clearErrors, watch } = useForm<
    DispenseInput,
    unknown,
    NewDispense
  >({
    resolver: zodResolver(dispenseFields(left, lots)),
    mode: 'onTouched',
    defaultValues: { lotId: lots[0]?.id ?? '', quantity: offered(lots[0]) },
  })
  const chosen = lots.find((lot) => lot.id === watch('lotId'))

  const quantityError = (error: FieldError | undefined) => {
    if (!error) return undefined
    // The contract's own ceiling is above any quantity prescribed.
    if (error.message === 'left' || error.type === 'too_big')
      return t('field.quantityLeft', { amount: amountIn(t, left, line.unit) })
    if (error.message === 'onHand')
      return chosen && t('field.quantityOnHand', { amount: amountIn(t, chosen.onHand, line.unit) })
    return t('field.quantity')
  }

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
          <Select
            label={t('batch.label')}
            required
            placeholder={chosen ? undefined : t('action.select')}
            options={lots.map((lot) => ({
              value: lot.id,
              label: [lot.number, formatDate(lot.expiryOn), lot.stockLocation].filter(Boolean).join(' · '),
            }))}
            name={field.name}
            value={chosen?.id ?? ''}
            onChange={(event) => {
              field.onChange(event)
              // Until a quantity is typed, it follows the batch.
              if (getFieldState('quantity').isDirty) return
              setValue('quantity', offered(lots.find((lot) => lot.id === event.target.value)))
              clearErrors('quantity')
            }}
            onBlur={field.onBlur}
            hint={
              chosen &&
              [
                t('batch.expiry', { date: formatDate(chosen.expiryOn) }),
                t('batch.onHand', { amount: amountIn(t, chosen.onHand, line.unit) }),
              ].join(' · ')
            }
            // The one chosen is no longer among them: emptied, expired or put aside since.
            error={chosen ? undefined : t('field.batchGone')}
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
            error={quantityError(fieldState.error)}
          />
        )}
      />
    </form>
  )
}
