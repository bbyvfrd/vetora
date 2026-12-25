import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import {
  type ControlledDrugs,
  type DrugRegister,
  isRegisterPeriod,
  type Me,
  type RegisterEntry,
  type RegisterPeriod,
} from '@vetora/contracts'
import {
  Badge,
  Button,
  compareText,
  DatePicker,
  EmptyState,
  FilterBar,
  formatDate,
  formatNumber,
  formatTime,
  Letterhead,
  PageBody,
  PageHeader,
  PrintPreview,
  PrintSection,
  PrintSheet,
  Select,
  SignatureBlock,
  Skeleton,
  Table,
  type TableColumn,
} from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { controlledDrugsQuery, drugRegisterQuery } from '../api/controlled-drugs'
import { locationOf } from '../api/practice'
import { fullName } from '../names'
import { nameOf } from '../products'
import { meQuery } from '../session'
import { practiceToday, wallClock } from '../time'
import { amountIn, unitAfter } from '../units'
import { LoadProblem } from './load-problem'

/**
 * Controlled drugs (#56; spec #54, "Web app"; stories 10 to 13): the register of one drug for a period, as the database
 * wrote it (RX-4), and its printed page. The page opens on the first drug by name and the month so far; what is on the
 * page is what is printed, one table for both (ADR 0004). An entry of a visit that is not completed says so (RX-2).
 */

type Drug = ControlledDrugs['drugs'][number]

export function ControlledDrugsPage() {
  const { t, i18n } = useTranslation()
  const { data: me } = useSuspenseQuery(meQuery)
  const drugs = useQuery(controlledDrugsQuery(me))
  const [drugId, setDrugId] = useState<string>()
  const [period, setPeriod] = useState<RegisterPeriod>(() => {
    const today = practiceToday(me.practice.timeZone)
    return { from: `${today.slice(0, 8)}01`, to: today }
  })
  // A day typed wrong is not in `period`, which keeps the last good one: nothing is shown until it is mended.
  const [typed, setTyped] = useState({ from: true, to: true })
  const [printing, setPrinting] = useState(false)

  const listed = (drugs.data ?? [])
    .map((drug) => ({ drug, name: nameOf(drug, i18n.language) }))
    .toSorted((a, b) => compareText(a.name, b.name))
  const chosen = listed.find(({ drug }) => drug.id === drugId) ?? listed[0]
  const whole = typed.from && typed.to && isRegisterPeriod(period)
  const register = useQuery({
    ...drugRegisterQuery(me, chosen?.drug.id ?? '', period),
    enabled: chosen !== undefined && whole,
  })

  const problemOf = (part: keyof RegisterPeriod) => {
    if (!period[part]) return t('field.required')
    if (part === 'from' || !period.from || !typed.from || isRegisterPeriod(period)) return undefined
    return period.to < period.from ? t('field.periodOrder') : t('field.periodMax')
  }
  const day = (part: keyof RegisterPeriod) => (
    <DatePicker
      label={t(`register.${part}`)}
      value={period[part]}
      onChange={(value) => setPeriod((before) => ({ ...before, [part]: value }))}
      labels={{
        open: t('calendar.open'),
        previousMonth: t('calendar.previousMonth'),
        nextMonth: t('calendar.nextMonth'),
        today: t('calendar.today'),
      }}
      invalidMessage={t('field.date', { example: formatDate(period[part] || practiceToday(me.practice.timeZone)) })}
      onValidityChange={(valid) => setTyped((before) => ({ ...before, [part]: valid }))}
      error={typed[part] ? problemOf(part) : undefined}
    />
  )

  const shown =
    chosen && register.data && whole && !register.isError ? { ...chosen, period, register: register.data } : undefined
  return (
    <>
      <PageHeader
        title={t('register.title')}
        actions={
          <Button icon="print" disabled={!shown} onClick={() => setPrinting(true)}>
            {t('action.print')}
          </Button>
        }
      />
      <PageBody>
        {drugs.isError ? <LoadProblem onRetry={() => void drugs.refetch()} /> : null}
        {drugs.isPending ? <Skeleton variant="block" lines={3} /> : null}
        {drugs.data && !chosen ? <EmptyState icon="medication" title={t('empty.controlledDrugs.title')} /> : null}
        {chosen ? (
          <>
            <FilterBar label={t('register.filters')}>
              <Select
                label={t('prescription.medication')}
                options={listed.map(({ drug, name }) => ({ value: drug.id, label: name }))}
                value={chosen.drug.id}
                onChange={(event) => setDrugId(event.target.value)}
              />
              {day('from')}
              {day('to')}
            </FilterBar>
            <section aria-label={chosen.name} aria-busy={register.isFetching || undefined}>
              {register.isError ? <LoadProblem onRetry={() => void register.refetch()} /> : null}
              {whole && register.isPending ? <Skeleton variant="block" lines={3} /> : null}
              {shown ? <Entries me={me} {...shown} /> : null}
            </section>
          </>
        ) : null}
      </PageBody>
      {printing && shown ? <PrintedRegister me={me} {...shown} onClose={() => setPrinting(false)} /> : null}
    </>
  )
}

type ShownRegister = { me: Me; drug: Drug; name: string; period: RegisterPeriod; register: DrugRegister }

/**
 * The entries, between what was on hand before the first and after the last, on the page and on paper alike. Those two
 * carry the unit; the columns hold numbers alone, so eight of them fit an A4 page.
 */
function Entries({ me, drug, name, register, compact }: ShownRegister & { compact?: boolean }) {
  const { t } = useTranslation()
  const amount = (quantity: number) => amountIn(t, quantity, drug.unit)
  const columns: TableColumn<RegisterEntry>[] = [
    { key: 'number', header: t('register.number'), numeric: true },
    {
      key: 'occurredAt',
      header: t('register.date'),
      render: ({ occurredAt }) => {
        const at = wallClock(occurredAt, me.practice.timeZone)
        return (
          <>
            {formatDate(at)}
            <div className="caption">{formatTime(at)}</div>
          </>
        )
      },
    },
    { key: 'kind', header: t('register.movement'), render: (entry) => <Movement entry={entry} /> },
    { key: 'patient', header: t('visitsToday.patient'), render: ({ visit }) => visit && <VisitOf visit={visit} /> },
    { key: 'dose', header: t('register.dose'), numeric: true, render: ({ dose }) => dose && formatNumber(dose) },
    {
      key: 'quantity',
      header: t('prescription.quantity'),
      numeric: true,
      render: ({ quantity }) => `${quantity > 0 ? '+' : ''}${formatNumber(quantity)}`,
    },
    {
      key: 'balanceAfter',
      header: t('register.onHand'),
      numeric: true,
      render: ({ balanceAfter }) => formatNumber(balanceAfter),
    },
    { key: 'signedBy', header: t('register.signedBy'), render: ({ signedBy }) => signedBy.displayName },
  ]
  return (
    <>
      <p>{t('register.onHandBefore', { amount: amount(register.balanceBefore) })}</p>
      <Table
        caption={name}
        columns={columns}
        rows={register.entries}
        rowKey={({ number }) => String(number)}
        density={compact ? 'compact' : 'default'}
        emptyText={t('empty.register.title')}
      />
      <p>{t('register.onHandAfter', { amount: amount(register.balanceAfter) })}</p>
    </>
  )
}

/** Why it moved, from which batch, and the delivery it came with. */
function Movement({ entry: { kind, batch, delivery } }: { entry: RegisterEntry }) {
  const { t } = useTranslation()
  const { supplier, documentNumber } = delivery ?? {}
  const document = [supplier, documentNumber && t('register.deliveryNumber', { number: documentNumber })]
  return (
    <>
      {t(`register.kind.${kind}`)}
      <div className="caption">
        {t('batch.numbered', { number: batch.number })}
        <br />
        {t('batch.expiry', { date: formatDate(batch.expiryOn) })}
      </div>
      {document.some(Boolean) ? <div className="caption">{document.filter(Boolean).join(' · ')}</div> : null}
    </>
  )
}

/** Whose visit it was, and that its record can still change while the visit is not completed (RX-2). */
function VisitOf({ visit }: { visit: NonNullable<RegisterEntry['visit']> }) {
  const { t } = useTranslation()
  return (
    <>
      {visit.patient.name}
      <div className="caption">{fullName(visit.client)}</div>
      {visit.completed ? null : <Badge status="warning">{t('register.visitOpen')}</Badge>}
    </>
  )
}

/** The A4 page for an inspection, signed by whoever answers for the drugs, in the language of the app. */
function PrintedRegister({ onClose, ...shown }: ShownRegister & { onClose: () => void }) {
  const { t } = useTranslation()
  const { me, drug, name, period } = shown
  const [from, to] = [formatDate(period.from), formatDate(period.to)]
  const branch = locationOf(me)
  const title = `${t('register.document')}: ${name}`
  return (
    <PrintPreview
      title={title}
      printLabel={t('action.print')}
      closeLabel={t('action.close')}
      fileName={`${title}, ${period.from}, ${period.to}`}
      onClose={onClose}
    >
      <PrintSheet label={title}>
        <Letterhead
          clinic={me.practice.name}
          details={branch ? [branch.name] : []}
          title={t('register.document')}
          meta={[
            { label: t('prescription.medication'), value: name },
            { label: t('register.unit'), value: unitAfter(t, '1', drug.unit) },
            { label: t('register.period'), value: `${from} – ${to}` },
            { label: t('register.issued'), value: formatDate(practiceToday(me.practice.timeZone)) },
          ]}
        />
        <PrintSection breakable>
          <Entries {...shown} compact />
        </PrintSection>
        <SignatureBlock
          signatures={[{ label: t('register.responsible') }]}
          signatureLabel={t('register.signature')}
          stamp={t('register.stamp')}
        />
      </PrintSheet>
    </PrintPreview>
  )
}
