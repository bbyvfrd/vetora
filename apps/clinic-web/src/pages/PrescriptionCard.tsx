import { useQuery } from '@tanstack/react-query'
import { can, type Me, type Prescription, type Visit } from '@vetora/contracts'
import { Button, Card, Combobox, formatCount, formatDate, Skeleton, Table, type TableColumn, toast } from '@vetora/ui'
import type { TFunction } from 'i18next'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { productsQuery } from '../api/prescriptions'
import { nameOf, productOptions } from '../products'
import { wallClock } from '../time'
import { amountIn, exactNumber } from '../units'
import { CancelPrescriptionDialog } from './CancelPrescriptionDialog'
import { ChangeProblem } from './changes'
import { DispenseDialog } from './DispenseDialog'
import { Calculated } from './DoseCalculator'
import { LoadProblem } from './load-problem'
import { PrescriptionLineForm } from './PrescriptionLineForm'
import { PrintButton } from './PrintDocument'
import {
  awaitsDispensing,
  draftOf,
  type Line,
  type LineForm,
  type Prescriptions,
  useLineForm,
  usePrescriptions,
} from './prescription-changes'

/**
 * The visit page's Prescription card (#43; spec #41, "Web app"; stories 23 and 26 to 40), between the note and the
 * invoice: one card for each of the visit's prescriptions, oldest first, numbered when there are several. A vet writes
 * the draft: the search offers the drugs among the products by any of their three names, the one chosen opens its
 * directions in place (`PrescriptionLineForm.tsx`), and the first line creates the draft. Issue prescription is the
 * draft's one button; issued, it is read only but for Cancel prescription, which asks for the reason, and New
 * prescription starts another. Each issued line the clinic supplies says how much of it was dispensed, and whoever
 * dispenses has Dispense on it until all of it is (#45, `DispenseDialog.tsx`); once some is, it can no longer be
 * cancelled. Everyone else reads, with nothing to press. As on the invoice card, changes go one at a
 * time, each against the version the last one answered, and a change a colleague's beat says so and offers the
 * prescriptions as they now stand, what is typed in an open form kept (`prescription-changes.ts`).
 */

/** How a line's medication is given, on one line: the dose, the route, how often, for how long, the note. */
function directionsOf(t: TFunction, line: Line): string {
  return [
    line.dose === null ? null : amountIn(t, line.dose, line.unit),
    line.route && t(`route.${line.route}`),
    line.frequency && t(`frequency.${line.frequency}`),
    line.days === null ? null : formatCount(line.days, t('count.day', { returnObjects: true })),
    line.note,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** A line's directions, and under them what its dose was worked out from (RX-5). */
function Directions({ line }: { line: Line }) {
  const { t } = useTranslation()
  return (
    <>
      {directionsOf(t, line)}
      {line.dose === null ? null : <Calculated of={{ ...line, dose: line.dose }} />}
    </>
  )
}

export function PrescriptionCards({ me, visit }: { me: Me; visit: Visit }) {
  const { t } = useTranslation()
  const work = usePrescriptions(me, visit)
  const all = work.prescriptions.data
  const draft = all && draftOf(all)
  const form = useLineForm(work, draft)
  const prescribes = can(me.practice.roles, 'prescribe')
  // The vet pressed New prescription: a draft to write, though none is stored until its first line.
  const [starting, setStarting] = useState(false)
  // The prescription this person just issued or cancelled, whose card takes the focus from the button that is gone.
  const [settled, setSettled] = useState<{ id: string; status: Prescription['status'] }>()

  if (!all) {
    return (
      <Card title={t('prescription.title')}>
        {work.prescriptions.isError ? (
          <LoadProblem onRetry={() => void work.prescriptions.refetch()} />
        ) : (
          <Skeleton variant="block" lines={3} />
        )}
      </Card>
    )
  }

  const stored = all.filter((item) => item.status !== 'draft')
  const writing = prescribes && (draft !== undefined || stored.length === 0 || starting || form.opened !== undefined)
  const several = stored.length + (writing || draft ? 1 : 0) > 1
  const titleAt = (index: number) =>
    several ? t('prescription.numbered', { number: index + 1 }) : t('prescription.title')

  const banner = (
    <ChangeProblem
      problem={form.problem ?? work.problem}
      onReload={async () => {
        const now = await work.reload()
        if (!now) return
        const nowDraft = draftOf(now)
        form.goOn(nowDraft)
        // What is typed for a draft a colleague issued goes on as the next one.
        if (form.opened && 'product' in form.opened && !nowDraft) setStarting(true)
      }}
    />
  )

  return (
    <>
      {banner}
      {stored.map((prescription, index) => (
        <StoredPrescription
          key={prescription.id}
          title={titleAt(index)}
          me={me}
          prescription={prescription}
          problem={banner}
          settled={settled?.id === prescription.id ? settled.status : undefined}
          onCancel={
            prescribes
              ? async (reason) => {
                  const done = await work.cancel(prescription.id, reason)
                  if (done) setSettled({ id: prescription.id, status: 'cancelled' })
                  return done
                }
              : undefined
          }
          onNew={prescribes && !writing && index === stored.length - 1 ? () => setStarting(true) : undefined}
        />
      ))}
      {writing ? (
        <DraftPrescription
          title={titleAt(stored.length)}
          me={me}
          visitId={visit.id}
          draft={draft}
          work={work}
          form={form}
          focused={starting}
          onIssued={(id) => {
            setStarting(false)
            setSettled({ id, status: 'issued' })
          }}
        />
      ) : draft || stored.length === 0 ? (
        <LinesCard
          title={titleAt(stored.length)}
          subtitle={draft ? t('prescription.status.draft') : undefined}
          lines={draft?.lines ?? []}
          emptyText={t('empty.prescriptions.title')}
          print={
            draft && draft.lines.length > 0 ? (
              <PrintPrescription me={me} id={draft.id} title={titleAt(stored.length)} />
            ) : undefined
          }
        />
      ) : null}
    </>
  )
}

type LinesCardProps = {
  title: string
  subtitle?: string
  lines: Line[]
  emptyText: string
  /** In the header: Print. */
  print?: ReactNode
  /** Above the table: the search, or a line's directions. */
  children?: ReactNode
  footer?: ReactNode
  /** It is issued: each line the clinic supplies says how much of it was dispensed. */
  dispensing?: boolean
  /** A line's buttons, and what their column is named. */
  actions?: (line: Line, name: string) => ReactNode
  actionsLabel?: string
}

/** A prescription as a table of its medications. */
function LinesCard({
  title,
  subtitle,
  lines,
  emptyText,
  print,
  children,
  footer,
  dispensing,
  actions,
  actionsLabel,
}: LinesCardProps) {
  const { t, i18n } = useTranslation()
  const columns: TableColumn<Line>[] = [
    {
      key: 'medication',
      header: t('prescription.medication'),
      render: (line) => (
        <>
          {nameOf(line, i18n.language)}
          {line.isControlled ? <div className="caption">{t('controlled.drug')}</div> : null}
        </>
      ),
    },
    { key: 'directions', header: t('prescription.directions'), render: (line) => <Directions line={line} /> },
    {
      key: 'quantity',
      header: t('prescription.quantity'),
      numeric: true,
      render: (line) => (
        <>
          {amountIn(t, line.quantity, line.unit)}
          {dispensing && line.suppliedByClinic ? (
            <div className="caption">
              {t('dispense.progress', { done: exactNumber(line.dispensed), total: exactNumber(line.quantity) })}
            </div>
          ) : null}
        </>
      ),
    },
    {
      key: 'supply',
      header: t('prescription.supply'),
      render: (line) => t(`prescription.suppliedBy.${line.suppliedByClinic ? 'clinic' : 'pharmacy'}`),
    },
    ...(actions
      ? [
          {
            key: 'actions',
            header: <span className="vt-sr">{actionsLabel}</span>,
            render: (line: Line) => actions(line, nameOf(line, i18n.language)),
          },
        ]
      : []),
  ]
  return (
    <Card title={title} subtitle={subtitle} actions={print} padding="none" footer={footer}>
      {children}
      <Table caption={title} columns={columns} rows={lines} rowKey={(line) => line.id} emptyText={emptyText} />
    </Card>
  )
}

/** Print, on a prescription's card. */
function PrintPrescription({ me, id, title }: { me: Me; id: string; title: string }) {
  const { t } = useTranslation()
  return (
    <PrintButton
      me={me}
      document={{ kind: 'prescription', prescriptionId: id }}
      aria-label={`${t('action.print')}: ${title}`}
    >
      {t('action.print')}
    </PrintButton>
  )
}

type StoredPrescriptionProps = {
  title: string
  me: Me
  prescription: Prescription
  /** Why the last change did not go through, said again in the dialog, which covers the page. */
  problem: ReactNode
  /** What this person just made it, issued or cancelled: its card takes the focus. */
  settled?: Prescription['status']
  /** Left out for whoever only reads. */
  onCancel?: (reason: string) => Promise<boolean>
  onNew?: () => void
}

/** An issued prescription, or one issued and then cancelled: read only, but for its cancelling and its dispensing. */
function StoredPrescription({ title, me, prescription, problem, settled, onCancel, onNew }: StoredPrescriptionProps) {
  const { t, i18n } = useTranslation()
  const [asking, setAsking] = useState(false)
  /** The line whose Dispense was pressed last, and whether its dialog is still open. */
  const [dispensing, setDispensing] = useState<{ lineId: string; open: boolean }>()
  const cancelled = prescription.status === 'cancelled'
  const cardRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (settled === prescription.status) cardRef.current?.focus()
  }, [settled, prescription.status])
  const pressed = prescription.lines.find((line) => line.id === dispensing?.lineId)
  // Dispensed in full, the line has no button left to hold the focus the dialog gave back: the card takes it.
  const done = pressed !== undefined && !dispensing?.open && !awaitsDispensing(prescription, pressed)
  useEffect(() => {
    if (done && document.activeElement === document.body) cardRef.current?.focus()
  }, [done])
  const at = cancelled ? prescription.cancelledAt : prescription.issuedAt
  const subtitle = [
    t(`prescription.status.${prescription.status}`),
    at && formatDate(wallClock(at, me.practice.timeZone), { style: 'long' }),
    cancelled ? prescription.cancelReason : prescription.prescriber.displayName,
  ]
    .filter(Boolean)
    .join(' · ')
  // Something handed over cannot be withdrawn: the record refuses it (vetora.prescription_dispensed).
  const untouched = prescription.lines.every((line) => line.dispensed === 0)
  const cancel = onCancel && !cancelled && untouched ? onCancel : undefined
  // A controlled medicine is for clinical staff to hand over (RX-4).
  const mayDispense = (line: Line) =>
    awaitsDispensing(prescription, line) &&
    can(me.practice.roles, line.isControlled ? 'dispenseControlled' : 'dispense')

  return (
    // biome-ignore lint/a11y/useSemanticElements: the card inside is the region; this only takes the focus.
    <div ref={cardRef} tabIndex={-1} role="group" aria-label={title}>
      <LinesCard
        title={title}
        subtitle={subtitle}
        lines={prescription.lines}
        emptyText={t('empty.prescriptions.title')}
        dispensing={prescription.status === 'issued'}
        print={cancelled ? undefined : <PrintPrescription me={me} id={prescription.id} title={title} />}
        actionsLabel={t('dispense.action')}
        actions={
          prescription.lines.some(mayDispense)
            ? (line, name) =>
                mayDispense(line) ? (
                  <Button size="sm" onClick={() => setDispensing({ lineId: line.id, open: true })}>
                    {t('dispense.action')}
                    <span className="vt-sr">{`: ${name}`}</span>
                  </Button>
                ) : null
            : undefined
        }
        footer={
          cancel || onNew ? (
            <>
              {cancel ? <Button onClick={() => setAsking(true)}>{t('prescription.cancel')}</Button> : null}
              {onNew ? <Button onClick={onNew}>{t('prescription.new')}</Button> : null}
            </>
          ) : undefined
        }
      />
      {pressed && dispensing?.open ? (
        <DispenseDialog
          me={me}
          prescription={prescription}
          line={pressed}
          name={nameOf(pressed, i18n.language)}
          onClose={() => setDispensing({ ...dispensing, open: false })}
        />
      ) : null}
      {asking && cancel ? (
        <CancelPrescriptionDialog
          onClose={() => setAsking(false)}
          problem={problem}
          onCancel={async (reason) => {
            const done = await cancel(reason)
            if (done) toast({ title: t('toast.prescription.cancelled'), status: 'success' })
            return done
          }}
        />
      ) : null}
    </div>
  )
}

const focusField = (around: HTMLElement | null) => around?.querySelector('input')?.focus()

type DraftPrescriptionProps = {
  title: string
  me: Me
  visitId: string
  /** Left out before the first line is saved. */
  draft?: Prescription
  work: Prescriptions
  form: LineForm
  /** Opened by New prescription: the focus goes to its search. */
  focused: boolean
  onIssued: (prescriptionId: string) => void
}

/** The prescription being written, for a vet. */
function DraftPrescription({ title, me, visitId, draft, work, form, focused, onIssued }: DraftPrescriptionProps) {
  const { t, i18n } = useTranslation()
  const language = i18n.language
  const products = useQuery(productsQuery(me)).data ?? []
  const [issuing, setIssuing] = useState(false)
  const [removing, setRemoving] = useState<string>()
  const searchRef = useRef<HTMLDivElement>(null)
  // The focus follows the work: to the search when the card is asked for, and back to it when a line's form closes.
  const refocus = useRef(focused)
  const open = form.opened !== undefined
  useEffect(() => {
    if (!open && refocus.current) focusField(searchRef.current)
    refocus.current = open
  }, [open])

  const line = form.opened && 'line' in form.opened ? form.opened.line : undefined
  const adding = form.opened && 'product' in form.opened ? form.opened.product : undefined
  const lines = draft?.lines ?? []
  // Nothing else is pressed while a line is written (what is typed would be left out of what is issued), or while a
  // removal, until its line is gone, or the issue is on its way.
  const busy = open || issuing || lines.some((item) => item.id === removing)

  const remove = async (prescriptionId: string, lineId: string) => {
    setRemoving(lineId)
    if (await work.remove(prescriptionId, lineId)) focusField(searchRef.current)
    else setRemoving(undefined)
  }
  const issue = async (prescriptionId: string) => {
    setIssuing(true)
    const issued = await work.issue(prescriptionId)
    setIssuing(false)
    if (!issued) return
    toast({ title: t('toast.prescription.issued'), status: 'success' })
    onIssued(prescriptionId)
  }

  const options = productOptions(products, 'drug', language)
  const productOf = (item: Line) => products.find((product) => product.id === item.productId)

  return (
    <LinesCard
      title={title}
      subtitle={draft ? t('prescription.status.draft') : undefined}
      lines={lines}
      emptyText={t('empty.prescriptionLines.title')}
      print={draft && lines.length > 0 && !busy ? <PrintPrescription me={me} id={draft.id} title={title} /> : undefined}
      actionsLabel={t('action.edit')}
      actions={(item, name) => (
        <span style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-1)' }}>
          <Button
            variant="ghost"
            size="sm"
            icon="edit"
            iconOnly
            disabled={busy}
            title={t('action.edit')}
            onClick={() => form.openLine(item)}
          >
            {`${t('action.edit')}: ${name}`}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon="close"
            iconOnly
            loading={removing === item.id}
            disabled={busy}
            title={t('action.remove')}
            onClick={() => draft && void remove(draft.id, item.id)}
          >
            {`${t('action.remove')}: ${name}`}
          </Button>
        </span>
      )}
      footer={
        draft && lines.length > 0 ? (
          <Button loading={issuing} disabled={busy} onClick={() => void issue(draft.id)}>
            {t('prescription.issue')}
          </Button>
        ) : undefined
      }
    >
      {line ? (
        <PrescriptionLineForm
          me={me}
          visitId={visitId}
          key={line.id}
          product={{
            id: line.productId,
            name: nameOf(line, language),
            unit: line.unit,
            packSize: productOf(line)?.packSize ?? null,
          }}
          line={line}
          saving={form.saving}
          blocked={form.problem !== undefined}
          onSave={(directions) => void form.save(directions)}
          onCancel={form.close}
        />
      ) : adding ? (
        <PrescriptionLineForm
          me={me}
          visitId={visitId}
          key={adding.id}
          product={{ id: adding.id, name: nameOf(adding, language), unit: adding.stockUnit, packSize: adding.packSize }}
          saving={form.saving}
          blocked={form.problem !== undefined}
          onSave={(directions) => void form.save(directions)}
          onCancel={form.close}
        />
      ) : (
        // Layout glue, as the invoice card pads its search above the table.
        <div ref={searchRef} style={{ padding: '0 var(--space-4) var(--space-3)' }}>
          <Combobox
            label={t('prescription.add')}
            hideLabel
            icon="add"
            placeholder={t('prescription.add')}
            emptyText={t('empty.search.title')}
            clearLabel={t('action.clear')}
            options={options}
            disabled={issuing}
            value={null}
            onChange={(productId) => {
              const product = products.find((item) => item.id === productId)
              if (product) form.openNew(product)
            }}
          />
        </div>
      )}
    </LinesCard>
  )
}
