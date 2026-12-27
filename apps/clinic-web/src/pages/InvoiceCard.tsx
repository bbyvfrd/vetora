import { useQuery } from '@tanstack/react-query'
import {
  can,
  type Invoice,
  type InvoiceCorrection,
  type Me,
  type SaleProducts,
  type Services,
  type Visit,
} from '@vetora/contracts'
import {
  Banner,
  Button,
  Card,
  Combobox,
  compareText,
  formatCount,
  formatMinorUnits,
  InvoiceTable,
  Skeleton,
  toast,
} from '@vetora/ui'
import type { TFunction } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { servicesQuery } from '../api/invoices'
import { visitPrescriptionsQuery } from '../api/prescriptions'
import { saleProductsQuery } from '../api/sales'
import { uuidv7 } from '../ids'
import { nameIn } from '../names'
import { nameOf, otherNames } from '../products'
import { amountIn } from '../units'
import { CorrectInvoiceDialog } from './CorrectInvoiceDialog'
import { ChangeProblem } from './changes'
import { DiscountDialog } from './DiscountDialog'
import { type ShownInvoice, useInvoice } from './invoice-changes'
import { stateOf, stateWord } from './invoice-state'
import { invoiceLines, invoiceTableLabels, invoiceTotals } from './invoice-table'
import { LoadProblem } from './load-problem'
import { PrintButton } from './PrintDocument'
import { awaitsDispensing } from './prescription-changes'
import { Replaces, VoidInvoiceDialog } from './VoidInvoiceDialog'

/**
 * The invoice card (#25; spec #18, "Web app": the invoice card; stories 56 to 61), a visit's or a sale's (#76), as the
 * design system's VisitPage example lays it out: a `Combobox` that searches the price list and the products by name in
 * the person's language, then the `InvoiceTable` of the lines, with the quantity editable and each line removable while
 * the invoice is a draft, and Issue invoice as the card's one button. The first thing chosen creates the draft with its
 * line; choosing one already on it raises that line's quantity (the example's rule). Every amount comes from the API in
 * minor units and is shown through the design system's money wrapper (IN-4); the table does no arithmetic and neither
 * does the card. Issued, the card is read only and shows Total, Paid and Balance due, and under its title whether it is
 * unpaid, partly paid or paid (#26; Take payment is the page's, `TakePaymentDialog.tsx`). How changes are sent is
 * `invoice-changes.ts`; one a colleague's beat says so and offers the invoice as it now stands. A medicine dispensed
 * (#45) is a line with its unit and its batch, fixed while the others can still change; until the invoice is issued, the
 * card warns how many medications of the visit's prescriptions are not yet dispensed and what there is not enough of,
 * and stops nothing. Discount opens `DiscountDialog.tsx` (#60): a line's own discount is told under its name, the whole
 * invoice's as rows above Total. Once issued, Correct invoice opens `CorrectInvoiceDialog.tsx` (#63): the draft in its
 * place then takes the card, saying what it corrects, which opens as it was issued.
 */

type InvoiceCardProps = {
  me: Me
  invoice: ShownInvoice
  /** How many medications of the visit's prescriptions are not yet dispensed. */
  waiting?: number
  /** Told once a correction's draft, of this id, has taken the invoice's place. */
  onCorrected?: (invoiceId: string) => void
}

/** The invoice card of a visit. */
export function VisitInvoiceCard({ me, visit }: { me: Me; visit: Visit }) {
  // The draft's id, made once, so a retry of its create changes nothing.
  const [id] = useState(uuidv7)
  const invoice = useInvoice(me, { id, visitId: visit.id, patientId: visit.patient.id, clientId: visit.owner.id })
  const prescriptions = useQuery(visitPrescriptionsQuery(me, visit.id)).data ?? []
  const waiting = prescriptions.flatMap((item) => item.lines.filter((line) => awaitsDispensing(item, line))).length
  return <InvoiceCard me={me} invoice={invoice} waiting={waiting} />
}

export function InvoiceCard({ me, invoice, waiting = 0, onCorrected }: InvoiceCardProps) {
  const { t, i18n } = useTranslation()
  const { current, query, problem, reload } = invoice
  const isSale = invoice.start.visitId === null
  const invoices = can(me.practice.roles, 'invoiceAndTakePayment')
  const editable = invoices && (!current || current.status === 'draft')
  const services = useQuery({ ...servicesQuery(me), enabled: editable && !isSale })
  const products = useQuery({ ...saleProductsQuery(me), enabled: editable })
  const [issuing, setIssuing] = useState(false)
  const [discounting, setDiscounting] = useState(false)
  const [correcting, setCorrecting] = useState(false)
  const [shown, setShown] = useState<Invoice['replaces'] & object>()
  const [chosen, setChosen] = useState<string | null>(null)

  /** The search shows what was chosen while its line is added, then empties for the next one, the focus staying in it. */
  const choose = (id: string | null) => {
    if (!id) return
    setChosen(id)
    const isService = services.data?.some((service) => service.id === id)
    void invoice.add(isService ? { serviceId: id } : { productId: id }).then(() => setChosen(null))
  }
  const issue = async () => {
    setIssuing(true)
    const issued = await invoice.issue()
    setIssuing(false)
    if (issued) toast({ title: t('toast.invoice.issued'), status: 'success' })
  }
  const correct = async (correction: InvoiceCorrection) => {
    const corrected = await invoice.correct(correction)
    if (!corrected) return false
    toast({ title: t('toast.invoice.corrected'), status: 'success' })
    onCorrected?.(correction.id)
    return true
  }

  if (current === undefined) {
    return (
      <Card title={t('invoice.title')}>
        {query.isError ? <LoadProblem onRetry={() => void query.refetch()} /> : <Skeleton variant="block" lines={3} />}
      </Card>
    )
  }

  const language = i18n.language
  const issued = current?.status === 'issued'
  const title = current?.number ? t('invoice.numbered', { number: current.number }) : t('invoice.title')
  const options = [
    ...serviceOptions(services.data ?? [], language),
    // On a visit, what needs a prescription is prescribed and dispensed in its own card.
    ...saleOptions(t, isSale ? products.data : products.data?.filter((item) => !item.needsPrescription), language),
  ]
  const short = editable && current ? shortOf(t, language, current) : []
  // Nobody named pays as the invoice is issued, so there it is Take payment that issues it (ADR 0014).
  const issuable = current?.clientId !== null || current.remainderMinor === 0
  const changeProblem = <ChangeProblem problem={problem} onReload={() => void reload()} />

  return (
    <Card
      title={title}
      subtitle={current ? t(stateWord(stateOf(current))) : undefined}
      actions={
        current && current.lines.length > 0 && (current.status === 'draft' || issued) ? (
          <PrintButton
            me={me}
            document={{ kind: 'invoice', invoiceId: current.id }}
            aria-label={`${t('action.print')}: ${title}`}
          >
            {t('action.print')}
          </PrintButton>
        ) : undefined
      }
      padding="none"
      footer={
        editable && current && current.lines.length > 0 ? (
          <>
            <Button variant="ghost" onClick={() => setDiscounting(true)}>
              {t('discount.title')}
            </Button>
            {issuable ? (
              <Button loading={issuing} onClick={() => void issue()}>
                {t('invoice.issue')}
              </Button>
            ) : null}
          </>
        ) : issued && invoices ? (
          <Button variant="ghost" onClick={() => setCorrecting(true)}>
            {t('correction.open')}
          </Button>
        ) : undefined
      }
    >
      {discounting || correcting ? null : changeProblem}
      {waiting > 0 && !issued ? (
        <div style={inset}>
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
      {short.length > 0 ? (
        <div style={inset}>
          <Banner status="warning" title={t('warning.notEnough.title')}>
            {short.map((text) => (
              <p key={text}>{text}</p>
            ))}
          </Banner>
        </div>
      ) : null}
      {editable ? (
        <div style={inset}>
          <Combobox
            label={isSale ? t('stock.addProduct') : t('invoice.addLine')}
            hideLabel
            icon="add"
            placeholder={isSale ? t('stock.addProduct') : t('invoice.addLine')}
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
        lines={current ? invoiceLines(t, language, current) : []}
        totals={current ? invoiceTotals(t, current) : []}
        currency={current?.currency ?? 'AZN'}
        labels={invoiceTableLabels(t)}
        emptyText={isSale ? t('empty.saleLines.title') : t('empty.invoiceLines.title')}
        onQuantityChange={editable && current ? (id, quantity) => void invoice.setQuantity(id, quantity) : undefined}
        onRemove={editable && current ? (id) => void invoice.remove(id) : undefined}
      />
      {current?.replaces ? (
        <div style={inset}>
          <Replaces replaced={current.replaces} onShow={setShown} />
        </div>
      ) : null}
      {shown ? <VoidInvoiceDialog me={me} replaced={shown} onClose={() => setShown(undefined)} /> : null}
      {correcting && issued && current.number ? (
        <CorrectInvoiceDialog
          invoice={{ ...current, number: current.number }}
          onClose={() => setCorrecting(false)}
          onCorrect={correct}
          problem={changeProblem}
        />
      ) : null}
      {discounting && editable && current ? (
        <DiscountDialog
          invoice={current}
          onClose={() => setDiscounting(false)}
          onGive={invoice.discount}
          problem={changeProblem}
        />
      ) : null}
    </Card>
  )
}

/** Layout glue: what stands beside the table is padded as the design system's example pads the search above it. */
const inset = { padding: '0 var(--space-4) var(--space-3)' }

/**
 * The price list as the search offers it. It covers the three names (#25): the label is the name in the person's
 * language, and the description, which the Combobox searches too, the price and then the other two names.
 */
const serviceOptions = (services: Services['services'], language: string) =>
  services.map((service) => ({
    value: service.id,
    label: nameIn(service.names, language),
    description: [formatMinorUnits(service.priceMinor, service.currency), ...otherNames(service, language)].join(' · '),
  }))

type SaleProduct = SaleProducts['products'][number]

const onHandText = (t: TFunction, onHand: number, unit: SaleProduct['unit']) =>
  t('batch.onHand', { amount: amountIn(t, onHand, unit) })

/** The products to sell, by name, with the price and what there is; one that needs a prescription says so and cannot be chosen. */
const saleOptions = (t: TFunction, products: SaleProduct[] = [], language: string) =>
  products
    .map((product) => ({
      value: product.id,
      label: nameOf(product, language),
      description: [
        product.needsPrescription
          ? t('sale.needsPrescription')
          : formatMinorUnits(product.priceMinor, product.currency),
        onHandText(t, product.onHand, product.unit),
        ...otherNames(product, language),
      ].join(' · '),
      disabled: product.needsPrescription,
    }))
    .toSorted((a, b) => compareText(a.label, b.label))

/** The products a draft sells more of than there is, with what there is. */
const shortOf = (t: TFunction, language: string, invoice: Invoice) =>
  invoice.lines.flatMap(({ description, unit, available, quantity }) =>
    available === null || unit === null || quantity <= available
      ? []
      : [`${nameIn(description, language)}. ${onHandText(t, available, unit)}`],
  )
