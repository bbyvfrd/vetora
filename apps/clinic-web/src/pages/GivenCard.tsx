import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  type Administration,
  CalendarDay,
  can,
  MEDICINE_ROUTES,
  type Me,
  MedicineRoute,
  NewAdministration,
  type PatientPreventive,
  type Products,
  proposedNextDate,
  takenForDose,
  type Visit,
} from '@vetora/contracts'
import {
  Banner,
  Button,
  Card,
  Combobox,
  formatDate,
  formatTime,
  Select,
  Skeleton,
  Table,
  type TableColumn,
  TextField,
  toast,
} from '@vetora/ui'
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { api } from '../api/client'
import { visitInvoiceQuery } from '../api/invoices'
import { preventiveQuery } from '../api/patients'
import { practiceParams } from '../api/practice'
import { administrationsQuery, doseBasisKey, productsQuery } from '../api/prescriptions'
import { nameIn } from '../names'
import { nameOf, productOptions } from '../products'
import { dayAfter, practiceToday, wallClock } from '../time'
import { amountIn, exactNumber, unitAfter } from '../units'
import { ChangeProblem } from './changes'
import { Calculated, DoseNotices, DosePerKgField, perKgField, useDoseCalculator, useFilledDose } from './DoseCalculator'
import { DateField } from './date-field'
import { LoadProblem } from './load-problem'
import { BatchSelect, type FieldRefusal, type Lot, quantityError, useMedicineAct } from './medicine-act'
import { typedNumber } from './typed-number'

/**
 * The visit page's Given in the room card (#46; spec #41, "Web app"; stories 54 to 62), between the note and the
 * prescription: what was given to the patient at this visit, with its dose, route, batch, who gave it and when. Whoever
 * gives finds a drug or a consumable by any of its three names, and its form takes the search's place: a drug's dose,
 * from the calculator of a prescription's line (#47), and route, the batch as at dispensing, and what leaves stock, which follows the dose until it is typed (a whole
 * ampoule for part of one). What is given on a schedule is recorded with when the next one is due (#91; PT-3), under
 * the protocol the product went under last. There is no edit and no undo, so the button records it at once. Once the invoice is issued
 * nothing more can be charged, and the card says so in the search's place. Everyone else reads the table.
 */

type Product = Products['products'][number]

export function GivenCard({ me, visit }: { me: Me; visit: Visit }) {
  const { t, i18n } = useTranslation()
  const language = i18n.language
  const given = useQuery(administrationsQuery(me, visit.id))
  const invoice = useQuery(visitInvoiceQuery(me, visit.id))
  const gives = can(me.practice.roles, 'give')
  const products = useQuery({ ...productsQuery(me), enabled: gives })
  const [chosen, setChosen] = useState<Product>()
  const searchRef = useRef<HTMLDivElement>(null)
  // The focus follows the work: back to the search when the form closes.
  const wasOpen = useRef(false)
  useEffect(() => {
    if (!chosen && wasOpen.current) searchRef.current?.querySelector('input')?.focus()
    wasOpen.current = chosen !== undefined
  }, [chosen])

  if (!given.data) {
    return (
      <Card title={t('given.title')}>
        {given.isError ? <LoadProblem onRetry={() => void given.refetch()} /> : <Skeleton variant="block" lines={3} />}
      </Card>
    )
  }

  const zone = me.practice.timeZone
  /** The time alone on the day of the visit, with its date on another. */
  const whenOf = (at: string) => {
    const [day, started] = [at, visit.startedAt].map((instant) => formatDate(wallClock(instant, zone)))
    const time = formatTime(wallClock(at, zone))
    return day === started ? time : `${day} · ${time}`
  }
  const columns: TableColumn<Administration>[] = [
    {
      key: 'name',
      header: t('given.product'),
      render: ({ schedule, ...item }) => (
        <>
          {nameOf(item, language)}
          {schedule ? (
            <div className="caption">
              {[
                nameIn(schedule.protocol.name, language),
                schedule.nextDueOn && t('preventive.nextDueOn', { date: formatDate(schedule.nextDueOn) }),
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          ) : null}
        </>
      ),
    },
    {
      key: 'dose',
      header: t('prescription.dose'),
      render: ({ given, unit }) =>
        given ? (
          <>
            {amountIn(t, given.dose, unit)}
            <Calculated of={{ ...given, unit }} />
          </>
        ) : null,
    },
    {
      key: 'route',
      header: t('prescription.route'),
      render: (item) => (item.given ? t(`route.${item.given.route}`) : null),
    },
    {
      key: 'quantity',
      header: t('given.quantity'),
      numeric: true,
      render: (item) => amountIn(t, item.quantity, item.unit),
    },
    { key: 'batch', header: t('batch.label'), render: (item) => item.batch.number },
    {
      key: 'by',
      header: t('given.by'),
      render: (item) => (
        <>
          {item.givenBy.displayName}
          <div className="caption">{whenOf(item.givenAt)}</div>
        </>
      ),
    },
  ]

  let entry: ReactNode = null
  if (gives && chosen) {
    entry = (
      <GiveForm
        key={chosen.id}
        me={me}
        visitId={visit.id}
        patient={visit.patient}
        product={chosen}
        invoiced={invoice.data?.status === 'issued'}
        onClose={() => setChosen(undefined)}
      />
    )
  } else if (gives && invoice.data?.status === 'issued') {
    entry = <p className="caption">{t('error.dispense.invoiced')}</p>
  } else if (products.isError) {
    entry = <LoadProblem onRetry={() => void products.refetch()} />
  } else if (gives) {
    entry = (
      <Combobox
        label={t('given.add')}
        hideLabel
        icon="add"
        placeholder={t('given.add')}
        emptyText={t('empty.search.title')}
        clearLabel={t('action.clear')}
        options={productOptions(products.data ?? [], ['drug', 'consumable'], language)}
        value={null}
        onChange={(productId) => setChosen(products.data?.find((item) => item.id === productId))}
      />
    )
  }

  return (
    <Card title={t('given.title')} padding="none">
      {entry ? (
        // Layout glue, as the prescription card pads its search above the table.
        <div ref={searchRef} style={{ padding: '0 var(--space-4) var(--space-3)' }}>
          {entry}
        </div>
      ) : null}
      <Table
        caption={t('given.title')}
        columns={columns}
        rows={given.data}
        rowKey={(item) => item.id}
        emptyText={t('empty.given.title')}
      />
    </Card>
  )
}

const shape = NewAdministration.shape

/** The form's fields, held to what the batch chosen holds; a consumable has neither dose nor route. */
const giveFields = (drug: boolean, lots: Lot[]) =>
  z
    .object({
      perKg: perKgField,
      dose: drug ? typedNumber.pipe(shape.given.unwrap().shape.dose) : z.string().transform(() => null),
      route: drug ? MedicineRoute : z.undefined(),
      lotId: z.string().refine((id) => lots.some((lot) => lot.id === id)),
      quantity: typedNumber.pipe(shape.quantity),
      /** Blank for none; with one, when the next is due, blank for never. */
      protocolId: z.string(),
      nextDueOn: z.literal('').or(CalendarDay),
    })
    .refine(({ lotId, quantity }) => quantity <= (lots.find((lot) => lot.id === lotId)?.onHand ?? quantity), {
      path: ['quantity'],
      error: 'onHand',
      // Said while the dose or the route is still missing too.
      when: ({ value }) => typeof (value as { quantity?: unknown }).quantity === 'number',
    })
type GiveInput = z.input<ReturnType<typeof giveFields>>
type GiveValues = z.output<ReturnType<typeof giveFields>>

type GiveFormProps = {
  me: Me
  visitId: string
  patient: Visit['patient']
  product: Product
  /** The visit's invoice is issued: nothing can be charged on it any more. */
  invoiced: boolean
  onClose: () => void
}

/** What is given, in the search's place: its batches read first, then the fields. */
function GiveForm({ me, visitId, patient, product, invoiced, onClose }: GiveFormProps) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const headingId = useId()
  const formId = useId()
  const { queryKey } = administrationsQuery(me, visitId)
  const preventive = useQuery(preventiveQuery(me, patient.id))
  const act = useMedicineAct({
    me,
    visitId,
    productId: product.id,
    send: (administrationId, body: NewAdministration) =>
      api.PUT('/api/p/{practiceId}/visits/{visitId}/administrations/{administrationId}', {
        params: { ...practiceParams(me), path: { practiceId: me.practice.id, visitId, administrationId } },
        body,
      }),
    apply: (data) => queryClient.setQueryData(queryKey, data.administrations),
    // The dose calculator's start too: a dose that comes out otherwise was shown from another weight.
    readAgain: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey }),
        queryClient.invalidateQueries({ queryKey: doseBasisKey(me, visitId) }),
        queryClient.invalidateQueries({ queryKey: preventiveQuery(me, patient.id).queryKey }),
      ]),
    endings: ['vetora.frozen_record'],
    onDone: () => {
      toast({ title: t('toast.given.recorded'), status: 'success' })
    },
    onClose,
  })
  const { lots, problem } = act
  const closed = invoiced || act.rule === 'vetora.frozen_record'
  // What is said in place of the fields, or above them, takes the focus from the button that is gone or was off.
  const bodyRef = useRef<HTMLDivElement>(null)
  const none = lots.data?.length === 0
  useEffect(() => {
    if (closed || none || problem) bodyRef.current?.focus()
  }, [closed, none, problem])

  let body: ReactNode
  if (closed) {
    body = (
      <Banner status="danger" title={t('error.give.title')}>
        {t('error.dispense.invoiced')}
      </Banner>
    )
  } else if (lots.data === undefined || preventive.data === undefined) {
    body =
      lots.isError || preventive.isError ? (
        <LoadProblem onRetry={() => void Promise.all([lots.refetch(), preventive.refetch()])} />
      ) : (
        <Skeleton variant="block" lines={2} />
      )
  } else if (none) {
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
        <GiveFields
          me={me}
          visitId={visitId}
          id={formId}
          labelledBy={headingId}
          product={product}
          lots={lots.data}
          protocols={preventive.data.protocols}
          birthDate={patient.birthDate}
          onGive={act.send}
        />
      </>
    )
  }
  const ready = !closed && lots.data !== undefined && preventive.data !== undefined && !none

  return (
    <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
      <h3 id={headingId} className="body-strong" style={{ margin: 0 }}>
        {nameOf(product, i18n.language)}
      </h3>
      {product.isControlled ? (
        <p className="caption" style={{ margin: 0 }}>
          {t('controlled.note')}
        </p>
      ) : null}
      <div ref={bodyRef} tabIndex={-1} style={{ display: 'grid', gap: 'var(--space-4)' }}>
        {body}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
        {/* The field left on the way here is not checked: its error would move the button from under the pointer. */}
        <Button onMouseDown={(event) => event.preventDefault()} onClick={onClose}>
          {t(ready ? 'action.cancel' : 'action.close')}
        </Button>
        {ready ? (
          <Button type="submit" form={formId} loading={act.pending} disabled={problem === 'conflict'}>
            {t('given.record')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

type GiveFieldsProps = {
  me: Me
  visitId: string
  id: string
  labelledBy: string
  product: Product
  /** At least one. */
  lots: Lot[]
  /** The protocols of the patient's species, a drug's to be given under. */
  protocols: PatientPreventive['protocols']
  birthDate: string | null
  /** Send it; why a field no longer fits, when that is why it was refused. */
  onGive: (body: NewAdministration) => Promise<FieldRefusal | undefined>
}

function GiveFields({ me, visitId, id, labelledBy, product, lots, protocols, birthDate, onGive }: GiveFieldsProps) {
  const { t, i18n } = useTranslation()
  const formRef = useRef<HTMLFormElement>(null)
  const today = practiceToday(me.practice.timeZone)
  /** When a protocol proposes the next one, for this patient given it today (PT-3). */
  const proposed = (protocolId: string) => {
    const protocol = protocols.find((item) => item.id === protocolId)
    return protocol ? proposedNextDate(protocol.interval, birthDate, today) : ''
  }
  const usual = protocols.find((item) => item.productIds.includes(product.id))?.id ?? ''
  const drug = product.kind === 'drug'
  const unit = product.stockUnit
  const { control, handleSubmit, getValues, setError, setValue, trigger, watch } = useForm<
    GiveInput,
    unknown,
    GiveValues
  >({
    resolver: zodResolver(giveFields(drug, lots)),
    mode: 'onTouched',
    defaultValues: {
      perKg: '',
      dose: '',
      route: undefined,
      lotId: lots[0]?.id ?? '',
      quantity: '',
      protocolId: usual,
      nextDueOn: proposed(usual),
    },
  })
  const chosen = lots.find((lot) => lot.id === watch('lotId'))

  /** The quantity last filled in from the dose: while the field still holds it, the next one takes its place. */
  const followed = useRef('')
  const follow = useCallback(() => {
    if (getValues('quantity') !== followed.current) return
    const dose = typedNumber.pipe(shape.given.unwrap().shape.dose).safeParse(getValues('dose'))
    // With no dose there is nothing to take: the quantity of the one before goes with it.
    followed.current = dose.success ? exactNumber(takenForDose(dose.data, unit)) : ''
    setValue('quantity', followed.current, { shouldValidate: dose.success })
  }, [getValues, setValue, unit])

  const calculator = useDoseCalculator({
    me,
    visitId,
    product: { id: product.id, unit },
    route: watch('route'),
    typed: watch('perKg'),
    dose: watch('dose'),
    stored: null,
    changing: false,
    dosed: drug,
  })
  useFilledDose(calculator, { opened: '', read: getValues, write: setValue, onDose: follow })

  // Opened from the search: the focus goes to the first thing to type.
  useEffect(() => {
    formRef.current?.querySelector<HTMLInputElement>(`input[name="${drug ? 'dose' : 'quantity'}"]`)?.focus()
  }, [drug])

  return (
    <form
      ref={formRef}
      id={id}
      noValidate
      aria-labelledby={labelledBy}
      style={{ display: 'grid', gap: 'var(--space-4)' }}
      onSubmit={handleSubmit(async ({ dose, route, lotId, quantity, protocolId, nextDueOn }) => {
        const given = dose !== null && route !== undefined ? { dose, route, calculation: calculator.calculation } : null
        const schedule = protocolId ? { protocolId, nextDueOn: nextDueOn || null } : undefined
        const refusal = await onGive({ productId: product.id, lotId, given, quantity, schedule })
        if (!refusal) return
        if (refusal === 'batchGone') setValue('lotId', '')
        else setError('quantity', { type: 'custom', message: refusal })
        const field = refusal === 'batchGone' ? 'lotId' : 'quantity'
        formRef.current?.querySelector<HTMLElement>(`[name="${field}"]`)?.focus()
      })}
    >
      {drug ? (
        <>
          <DoseNotices calculator={calculator} timeZone={me.practice.timeZone} />
          <Controller
            control={control}
            name="perKg"
            render={({ field, fieldState }) => (
              <DosePerKgField
                calculator={calculator}
                stockUnit={unit}
                timeZone={me.practice.timeZone}
                name={field.name}
                value={field.value}
                onChange={field.onChange}
                onBlur={field.onBlur}
                invalid={fieldState.error !== undefined}
              />
            )}
          />
        </>
      ) : null}
      <div
        // Layout glue: as many columns as fit, as a prescription line's form has.
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          alignItems: 'start',
          gap: 'var(--space-4)',
        }}
      >
        {drug ? (
          <>
            <Controller
              control={control}
              name="dose"
              render={({ field, fieldState }) => (
                <TextField
                  label={t('prescription.dose')}
                  required
                  inputMode="decimal"
                  autoComplete="off"
                  suffix={unitAfter(t, field.value, unit)}
                  name={field.name}
                  value={field.value}
                  onChange={(event) => {
                    field.onChange(event)
                    follow()
                  }}
                  onBlur={field.onBlur}
                  error={fieldState.error ? t('field.dose') : undefined}
                />
              )}
            />
            <Controller
              control={control}
              name="route"
              render={({ field, fieldState }) => (
                <Select
                  label={t('prescription.route')}
                  required
                  placeholder={t('action.select')}
                  options={MEDICINE_ROUTES.map((route) => ({ value: route, label: t(`route.${route}`) }))}
                  name={field.name}
                  value={field.value ?? ''}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  error={fieldState.error ? t('field.route') : undefined}
                />
              )}
            />
          </>
        ) : null}
        <Controller
          control={control}
          name="lotId"
          render={({ field }) => (
            <BatchSelect
              lots={lots}
              chosen={chosen}
              unit={unit}
              name={field.name}
              onChange={(lotId) => {
                field.onChange(lotId)
                if (getValues('quantity')) void trigger('quantity')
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
              label={t('given.quantity')}
              required
              inputMode="decimal"
              autoComplete="off"
              suffix={unitAfter(t, field.value, unit)}
              name={field.name}
              value={field.value}
              onChange={field.onChange}
              onBlur={field.onBlur}
              error={quantityError(t, fieldState.error, chosen, unit)}
            />
          )}
        />
        {drug && protocols.length > 0 ? (
          <Controller
            control={control}
            name="protocolId"
            render={({ field }) => (
              <Select
                label={t('given.protocol')}
                placeholder={t('given.noProtocol')}
                options={protocols.map(({ id, name }) => ({ value: id, label: nameIn(name, i18n.language) }))}
                {...field}
                onChange={(event) => {
                  field.onChange(event)
                  setValue('nextDueOn', proposed(event.target.value), { shouldValidate: true })
                }}
              />
            )}
          />
        ) : null}
        {watch('protocolId') ? (
          <Controller
            control={control}
            name="nextDueOn"
            render={({ field, fieldState }) => (
              <DateField
                label={t('preventive.nextDue')}
                hint={t('preventive.nextDueHint')}
                field={field}
                min={dayAfter(today)}
                rangeMessage={t('field.nextDue')}
                error={fieldState.error && t('field.nextDue')}
              />
            )}
          />
        ) : null}
      </div>
    </form>
  )
}
