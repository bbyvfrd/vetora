import type { GivenDiscount, Invoice } from '@vetora/contracts'
import { formatDate, formatNumber, type InvoiceLine, type InvoiceTotal } from '@vetora/ui'
import type { TFunction } from 'i18next'
import { nameIn } from '../names'
import { unitAfter } from '../units'

/** What the `InvoiceTable` shows of an invoice: the visit page's card (#25), and a void one's dialog (#63). */

/** The percentage only when it was given as one. */
const discountLabel = (t: TFunction, { percent, reason }: GivenDiscount) =>
  percent === null
    ? t('discount.given', { reason })
    : t('discount.givenPercent', { percent: formatNumber(percent), reason })

export const invoiceLines = (t: TFunction, language: string, invoice: Invoice): InvoiceLine[] =>
  invoice.lines.map((line) => ({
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
        ...(line.discount ? [discountLabel(t, line.discount)] : []),
      ].join(' · ') || undefined,
    price: line.unitPriceMinor,
    // The whole invoice's discount is a row of its own under the lines, which then show what they come to before it.
    amount: invoice.discount ? line.grossMinor : line.totalMinor,
    fixed: line.actId !== null,
  }))

/** Total, under what a discount on the whole invoice takes off; once issued, what was paid of it and what is still owed. */
export const invoiceTotals = (t: TFunction, invoice: Invoice): InvoiceTotal[] => [
  ...(invoice.discount
    ? [
        { id: 'subtotal', label: t('invoice.subtotal'), amount: invoice.subtotalMinor },
        { id: 'discount', label: discountLabel(t, invoice.discount), amount: -invoice.discount.amountMinor },
      ]
    : []),
  { id: 'total', label: t('invoice.total'), amount: invoice.totalMinor, strong: true },
  ...(invoice.status === 'issued'
    ? [
        { id: 'paid', label: t('invoice.paid'), amount: invoice.paidMinor },
        { id: 'balance', label: t('invoice.balanceDue'), amount: invoice.remainderMinor, strong: true },
      ]
    : invoice.paidMinor > 0
      ? // A draft that corrects an invoice: what was paid of that one (#63).
        [{ id: 'paid', label: t('invoice.paid'), amount: invoice.paidMinor }]
      : []),
]

/** The table's headings, and its remove buttons' name. */
export const invoiceTableLabels = (t: TFunction) => ({
  item: t('invoice.column.item'),
  quantity: t('invoice.column.quantity'),
  price: t('invoice.column.price'),
  amount: t('invoice.column.amount'),
  remove: t('invoice.remove'),
})
