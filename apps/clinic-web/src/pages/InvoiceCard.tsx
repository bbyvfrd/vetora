import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  can,
  type Discount,
  type GivenDiscount,
  type Invoice,
  type Me,
  type Visit,
  versionTag,
} from '@vetora/contracts'
import {
  Banner,
  Button,
  Card,
  Combobox,
  formatCount,
  formatDate,
  formatMinorUnits,
  formatNumber,
  type InvoiceLine,
  InvoiceTable,
  type InvoiceTotal,
  Skeleton,
  toast,
} from '@vetora/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '../api/client'
import { servicesQuery, visitInvoiceQuery } from '../api/invoices'
import { practiceParams } from '../api/practice'
import { visitPrescriptionsQuery } from '../api/prescriptions'
import { visitQuery, visitsTodayQuery } from '../api/visits'
import { uuidv7 } from '../ids'
import { nameIn } from '../names'
import { unitAfter } from '../units'
import { ChangeProblem, useChanges } from './changes'
import { DiscountDialog } from './DiscountDialog'
import { LoadProblem } from './load-problem'
import { awaitsDispensing } from './prescription-changes'

/**
 * The visit page's invoice card (#25; spec #18, "Web app": the invoice card; stories 56 to 61), as the design system's
 * VisitPage example lays it out: a `Combobox` that searches the price list by name in the person's language, then the
 * `InvoiceTable` of the lines, with the quantity editable and each line removable while the invoice is a draft, and
 * Issue invoice as the card's one button. The first service chosen creates the draft with its line; choosing a service
 * already on it raises that line's quantity (the example's rule). Every amount comes from the API in minor units and
 * is shown through the design system's money wrapper (IN-4); the table does no arithmetic and neither does the card.
 * Issued, the card is read only and shows Total, Paid and Balance due, and under its title whether it is unpaid,
 * partly paid or paid (#26; Take payment is the visit page's, `TakePaymentDialog.tsx`). Changes go one at a time, each
 * against the version the last one answered, so quick clicks never refuse each other; a change a colleague's beat says
 * so and offers the invoice as it now stands. A medicine dispensed (#45) is a line with its unit and its batch, fixed
 * while the services can still change; until the invoice is issued, the card warns how many medications of the visit's
 * prescriptions are not yet dispensed, and stops nothing. Discount opens `DiscountDialog.tsx` (#60): a line's own
 * discount is told under its name, the whole invoice's as rows above Total.
 */

/** An invoice's state as its card names it: a draft, or once issued what its payments cover (story 69). */
function stateOf(invoice: Invoice): 'draft' | 'unpaid' | 'partlyPaid' | 'paid' {
  if (invoice.status === 'draft') return 'draft'
  if (invoice.remainderMinor <= 0) return 'paid'
  return invoice.paidMinor > 0 ? 'partlyPaid' : 'unpaid'
}

export function InvoiceCard({ me, visit }: { me: Me; visit: Visit }) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const invoiceQuery = visitInvoiceQuery(me, visit.id)
  const invoice = useQuery(invoiceQuery)
  const current = invoice.data
  const editable = can(me.practice.roles, 'invoiceAndTakePayment') && current?.status !== 'issued'
  const services = useQuery({ ...servicesQuery(me), enabled: editable })
  const prescriptions = useQuery(visitPrescriptionsQuery(me, visit.id)).data ?? []
  // The draft's id, made once, so a retry of its create changes nothing.
  const [draftId] = useState(uuidv7)
  const [issuing, setIssuing] = useState(false)
  const [discounting, setDiscounting] = useState(false)
  const [chosen, setChosen] = useState<string | null>(null)
  const { send, problem, clearProblem } = useChanges<Invoice>((answer) =>
    queryClient.setQueryData(invoiceQuery.queryKey, answer),
  )

  /** The invoice as the last change left it, read when a change is sent, not when it was asked for. */
  const latest = () => queryClient.getQueryData(invoiceQuery.queryKey) ?? null
  const changeParams = (stored: Invoice) => ({
    header: { ...practiceParams(me).header, 'if-match': versionTag(stored.version) },
  })

  const refreshList = () => queryClient.invalidateQueries({ queryKey: visitsTodayQuery(me).queryKey })

  /**
   * A service chosen in the search: a new line, the draft itself when there is none yet, or one more of a line. The
   * search shows the service while its line is added, then empties for the next one, the focus staying in it.
   */
  const choose = (serviceId: string | null) => {
    if (!serviceId) return
    setChosen(serviceId)
    const added = send(async () => {
      const stored = latest()
      if (!stored) {
        const created = await api.PUT('/api/p/{practiceId}/invoices/{invoiceId}', {
          params: { ...practiceParams(me), path: { practiceId: me.practice.id, invoiceId: draftId } },
          body: {
            visitId: visit.id,
            patientId: visit.patient.id,
            clientId: visit.owner.id,
            line: { id: uuidv7(), serviceId, quantity: 1 },
          },
        })
        void refreshList()
        return created
      }
      const line = stored.lines.find((item) => item.serviceId === serviceId)
      if (line) return putQuantity(stored, line.id, line.quantity + 1)
      return api.PUT('/api/p/{practiceId}/invoices/{invoiceId}/lines/{lineId}', {
        params: {
          ...changeParams(stored),
          path: { practiceId: me.practice.id, invoiceId: stored.id, lineId: uuidv7() },
        },
        body: { serviceId, quantity: 1 },
      })
    })
    void added.then(() => setChosen(null))
  }

  const putQuantity = (stored: Invoice, lineId: string, quantity: number) =>
    api.PUT('/api/p/{practiceId}/invoices/{invoiceId}/lines/{lineId}/quantity', {
      params: { ...changeParams(stored), path: { practiceId: me.practice.id, invoiceId: stored.id, lineId } },
      body: { quantity },
    })

  const setQuantity = (lineId: string, quantity: number) =>
    void send(async () => {
      const stored = latest()
      if (!stored) throw new Error('a line changed on no invoice')
      return putQuantity(stored, lineId, quantity)
    })

  const remove = (lineId: string) =>
    void send(async () => {
      const stored = latest()
      if (!stored) throw new Error('a line removed from no invoice')
      return api.POST('/api/p/{practiceId}/invoices/{invoiceId}/lines/{lineId}/remove', {
        params: { ...changeParams(stored), path: { practiceId: me.practice.id, invoiceId: stored.id, lineId } },
      })
    })

  const discount = (lineId: string | null, given: Discount | null) =>
    send(async () => {
      const stored = latest()
      if (!stored) throw new Error('a discount on no invoice')
      const path = { practiceId: me.practice.id, invoiceId: stored.id }
      const body = { discount: given }
      return lineId === null
        ? api.PUT('/api/p/{practiceId}/invoices/{invoiceId}/discount', {
            params: { ...changeParams(stored), path },
            body,
          })
        : api.PUT('/api/p/{practiceId}/invoices/{invoiceId}/lines/{lineId}/discount', {
            params: { ...changeParams(stored), path: { ...path, lineId } },
            body,
          })
    })

  const issue = async () => {
    setIssuing(true)
    const issued = await send(async () => {
      const stored = latest()
      if (!stored) throw new Error('an invoice issued that is not there')
      return api.POST('/api/p/{practiceId}/invoices/{invoiceId}/issue', {
        params: { ...changeParams(stored), path: { practiceId: me.practice.id, invoiceId: stored.id } },
      })
    })
    setIssuing(false)
    if (!issued) return
    toast({ title: t('toast.invoice.issued'), status: 'success' })
    void refreshList()
    // The owner now owes the total: the header's Balance due.
    void queryClient.invalidateQueries({ queryKey: visitQuery(me, visit.id).queryKey })
  }

  /** After a 412: the invoice as it now stands, and the problem gone. */
  const reload = async () => {
    await invoice.refetch()
    clearProblem()
  }

  if (!invoice.isSuccess) {
    return (
      <Card title={t('invoice.title')}>
        {invoice.isError ? (
          <LoadProblem onRetry={() => void invoice.refetch()} />
        ) : (
          <Skeleton variant="block" lines={3} />
        )}
      </Card>
    )
  }

  const language = i18n.language
  const issued = current?.status === 'issued'
  const title = issued && current.number ? t('invoice.numbered', { number: current.number }) : t('invoice.title')
  /** The percentage only when it was given as one. */
  const discountLabel = ({ percent, reason }: GivenDiscount) =>
    percent === null
      ? t('discount.given', { reason })
      : t('discount.givenPercent', { percent: formatNumber(percent), reason })
  const lines: InvoiceLine[] = (current?.lines ?? []).map((line) => ({
    id: line.id,
    name: nameIn(line.description, language),
    quantity: line.quantity,
    unit: line.unit ? unitAfter(t, formatNumber(line.quantity), line.unit) : undefined,
    detail:
      [
        ...(line.batch
          ? [
              t('batch.numbered', { number: line.batch.number }),
              t('batch.expiry', { date: formatDate(line.batch.expiryOn) }),
            ]
          : []),
        ...(line.discount ? [discountLabel(line.discount)] : []),
      ].join(' · ') || undefined,
    price: line.unitPriceMinor,
    // The whole invoice's discount is a row of its own under the lines, which then show what they come to before it.
    amount: current?.discount ? line.grossMinor : line.totalMinor,
    fixed: line.actId !== null,
  }))
  const totals: InvoiceTotal[] = current
    ? [
        ...(current.discount
          ? [
              { id: 'subtotal', label: t('invoice.subtotal'), amount: current.subtotalMinor },
              { id: 'discount', label: discountLabel(current.discount), amount: -current.discount.amountMinor },
            ]
          : []),
        { id: 'total', label: t('invoice.total'), amount: current.totalMinor, strong: true },
        ...(issued
          ? [
              { id: 'paid', label: t('invoice.paid'), amount: current.paidMinor },
              { id: 'balance', label: t('invoice.balanceDue'), amount: current.remainderMinor, strong: true },
            ]
          : []),
      ]
    : []
  // The search covers the three names (the ticket's path): the label is the name in the person's language, and the
  // description, which the Combobox searches too, the price and then the other two names.
  const options = (services.data ?? []).map((service) => {
    const label = nameIn(service.names, language)
    const others = Object.values(service.names).filter((name): name is string => name !== null && name !== label)
    return {
      value: service.id,
      label,
      description: [formatMinorUnits(service.priceMinor, service.currency), ...others].join(' · '),
    }
  })
  const waiting = issued
    ? 0
    : prescriptions.flatMap((item) => item.lines.filter((line) => awaitsDispensing(item, line))).length
  const subtitle = current ? t(`invoice.status.${stateOf(current)}`) : undefined

  return (
    <Card
      title={title}
      subtitle={subtitle}
      padding="none"
      footer={
        editable && current && current.lines.length > 0 ? (
          <>
            <Button variant="ghost" onClick={() => setDiscounting(true)}>
              {t('discount.title')}
            </Button>
            <Button loading={issuing} onClick={() => void issue()}>
              {t('invoice.issue')}
            </Button>
          </>
        ) : undefined
      }
    >
      {discounting ? null : <ChangeProblem problem={problem} onReload={() => void reload()} />}
      {waiting > 0 ? (
        // Layout glue, as the search below it.
        <div style={{ padding: '0 var(--space-4) var(--space-3)' }}>
          <Banner
            status="warning"
            title={t('warning.notDispensed.title', {
              count: formatCount(waiting, t('count.medication', { returnObjects: true })),
            })}
          >
            {t('warning.notDispensed.body')}
          </Banner>
        </div>
      ) : null}
      {editable ? (
        // Layout glue, as the example pads the search above the table.
        <div style={{ padding: '0 var(--space-4) var(--space-3)' }}>
          <Combobox
            label={t('invoice.addService')}
            hideLabel
            icon="add"
            placeholder={t('invoice.addService')}
            emptyText={t('empty.search.title')}
            clearLabel={t('action.clear')}
            options={options}
            value={chosen}
            onChange={choose}
          />
        </div>
      ) : null}
      <InvoiceTable
        caption={title}
        lines={lines}
        totals={totals}
        currency={current?.currency ?? 'AZN'}
        labels={{
          item: t('invoice.column.item'),
          quantity: t('invoice.column.quantity'),
          price: t('invoice.column.price'),
          amount: t('invoice.column.amount'),
          remove: t('invoice.remove'),
        }}
        emptyText={t('empty.invoiceLines.title')}
        onQuantityChange={editable && current ? setQuantity : undefined}
        onRemove={editable && current ? remove : undefined}
      />
      {discounting && editable && current ? (
        <DiscountDialog
          invoice={current}
          onClose={() => setDiscounting(false)}
          onGive={discount}
          problem={<ChangeProblem problem={problem} onReload={() => void reload()} />}
        />
      ) : null}
    </Card>
  )
}
