import { z } from 'zod'
import { Descriptions } from './descriptions.js'
import { PracticeHeaders, PracticePath, VersionTag } from './practice.js'
import { Batch, StockUnit } from './products.js'

/**
 * The price list and a visit's invoice (spec #18, "Visit and money behaviour": the invoice; stories 56 to 61; #25).
 * Money travels as integer minor units beside its currency (IN-4), never as a decimal: 2500 is 25,00 ₼, and only the
 * design system's money wrapper turns it into an amount on screen. The draft invoice is created with its first line
 * by a `PUT` on an id the client generates, so a retry changes nothing; every later change carries the invoice's
 * version in `If-Match` and is refused with 412 when another change came first (spec 0001, "API conventions"). A sale
 * at the counter (spec #75) is the same invoice with no visit, and with a client or nobody.
 */

/** An amount in whole minor units (qəpik for AZN), signed where the field says so. */
export const MinorUnits = z.int()
export type MinorUnits = z.infer<typeof MinorUnits>

/** The currencies money is kept in; AZN alone for now (spec 0002, "Money"). */
export const Currency = z.enum(['AZN'])
export type Currency = z.infer<typeof Currency>

/** What a service is, for the price list's grouping. */
export const ServiceCategory = z.enum(['consultation', 'procedure', 'lab', 'grooming', 'boarding', 'other'])
export type ServiceCategory = z.infer<typeof ServiceCategory>

/** GET /api/p/{practiceId}/services response: the active services of the price list. */
export const Services = z.object({
  services: z.array(
    z.object({
      id: z.uuid(),
      names: Descriptions,
      category: ServiceCategory,
      /** The price of one unit now. */
      priceMinor: MinorUnits.nonnegative(),
      currency: Currency,
    }),
  ),
})
export type Services = z.infer<typeof Services>

/** The path of an invoice: its id, a UUID v7 the client generates when it creates the draft. */
export const InvoicePath = PracticePath.extend({ invoiceId: z.uuidv7() })
export type InvoicePath = z.infer<typeof InvoicePath>

/** The path of a line of an invoice: its id, a UUID v7 the client generates when it adds the line. */
export const InvoiceLinePath = InvoicePath.extend({ lineId: z.uuidv7() })
export type InvoiceLinePath = z.infer<typeof InvoiceLinePath>

/** The headers of a change to an invoice: the practice's, and the invoice's version the change was made against. */
export const InvoiceChangeHeaders = PracticeHeaders.extend({
  /** The invoice's version as the person last read it, `"3"`: a change made against an older one answers 412. */
  'if-match': VersionTag,
})
export type InvoiceChangeHeaders = z.infer<typeof InvoiceChangeHeaders>

/** How many a line charges: above zero and at most 9999, to a thousandth. */
export const Quantity = z.number().positive().max(9999).multipleOf(0.001)
export type Quantity = z.infer<typeof Quantity>

const NewServiceLine = z.object({ serviceId: z.uuid(), quantity: Quantity })
const NewProductLine = z.object({
  /** One that is sold without a prescription (#76). */
  productId: z.uuid(),
  /** In the product's stock unit. */
  quantity: Quantity,
})

/** PUT …/invoices/{invoiceId}/lines/{lineId} request: a service of the price list or a product to sell, and how many. */
export const NewLine = z.union([NewServiceLine, NewProductLine])
export type NewLine = z.infer<typeof NewLine>

/** The id of a draft's first line, made with it: a UUID v7 the client generates. */
const firstLine = { id: z.uuidv7() }

/**
 * PUT /api/p/{practiceId}/invoices/{invoiceId} request: the draft invoice of a visit, or of a sale at the counter, with
 * its first line. Billing stores the visit, patient and client it is given (BL-2); the API checks they are the visit's.
 */
export const NewInvoice = z.union([
  z.object({
    visitId: z.uuid(),
    patientId: z.uuid(),
    clientId: z.uuid(),
    line: z.union([NewServiceLine.extend(firstLine), NewProductLine.extend(firstLine)]),
  }),
  z.object({
    /** No visit: a sale (BL-1). */
    visitId: z.null(),
    /** Null for somebody who is not registered, or not asked. */
    clientId: z.uuid().nullable(),
    line: NewProductLine.extend(firstLine),
  }),
])
export type NewInvoice = z.infer<typeof NewInvoice>

/** PUT …/invoices/{invoiceId}/client request: who a sale is to, while it is a draft (#76). */
export const InvoiceClient = z.object({
  /** Null for nobody named, who then pays in full. */
  clientId: z.uuid().nullable(),
})
export type InvoiceClient = z.infer<typeof InvoiceClient>

/** PUT …/invoices/{invoiceId}/lines/{lineId}/quantity request. */
export const LineQuantity = z.object({ quantity: Quantity })
export type LineQuantity = z.infer<typeof LineQuantity>

/** Why a discount was given; kept with it. */
const DiscountReason = z.string().trim().min(1).max(200)

/**
 * A discount as it is given (#60): a percentage, to two decimals, or an amount, with its reason. An amount is held to
 * what the line, or the invoice, comes to.
 */
export const Discount = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('percent'),
    /** Above zero and up to 100. */
    percent: z.number().positive().max(100).multipleOf(0.01),
    /** What the client is given it for. */
    reason: DiscountReason,
  }),
  z.object({
    type: z.literal('amount'),
    /** Whole minor units, off the line's or the invoice's total. */
    amountMinor: MinorUnits.positive(),
    /** What the client is given it for. */
    reason: DiscountReason,
  }),
])
export type Discount = z.infer<typeof Discount>

/** PUT …/invoices/{invoiceId}/discount and …/lines/{lineId}/discount request: the discount that stands from now on. */
export const DiscountChange = z.object({
  /** Null takes the discount away. */
  discount: Discount.nullable(),
})
export type DiscountChange = z.infer<typeof DiscountChange>

/** A discount as an invoice shows it. */
export const GivenDiscount = z.object({
  /** The percentage it was given as; null for an amount. */
  percent: z.number().positive().nullable(),
  /** What it takes off now, in minor units. */
  amountMinor: MinorUnits.nonnegative(),
  /** What the client was given it for. */
  reason: z.string(),
})
export type GivenDiscount = z.infer<typeof GivenDiscount>

/**
 * draft while lines are added; issued once it has its number and its charge (frozen from then on); void once corrected
 * (#63); discarded for a draft cancelled, a sale's (#77) or with its visit.
 */
export const InvoiceStatus = z.enum(['draft', 'issued', 'void', 'discarded'])
export type InvoiceStatus = z.infer<typeof InvoiceStatus>

/** What a line charges for: a service from the price list, a medicine dispensed (#45), one given in the room (#46), or a product sold (#76). */
export const InvoiceLineKind = z.enum(['service', 'dispense', 'administration', 'sale'])
export type InvoiceLineKind = z.infer<typeof InvoiceLineKind>

/**
 * An invoice as the visit page's card shows it, every change to it answering the same. Removed lines are left out;
 * the totals are worked out by the API from the lines (spec 0002, "Value sourcing": Issue an invoice).
 */
export const Invoice = z.object({
  id: z.uuid(),
  status: InvoiceStatus,
  /** What the next change sends back in `If-Match`. */
  version: z.number().int().positive(),
  /** Taken at issue, gapless per practice; null while a draft. */
  number: z.string().nullable(),
  /** UTC instant, shown in the practice's time zone. */
  issuedAt: z.iso.datetime().nullable(),
  visitId: z.uuid().nullable(),
  patientId: z.uuid().nullable(),
  clientId: z.uuid().nullable(),
  currency: Currency,
  lines: z.array(
    z.object({
      id: z.uuid(),
      kind: InvoiceLineKind,
      serviceId: z.uuid().nullable(),
      /** The medicine, or the product sold; null for a service. */
      productId: z.uuid().nullable(),
      /** The service's or the product's names when the line was added. */
      description: Descriptions,
      quantity: z.number().positive(),
      /** What a product is counted in; null for a service. */
      unit: StockUnit.nullable(),
      /** The batches it came from: a medicine's one, and those a sale took once it is issued. Empty for a service. */
      batches: z.array(Batch),
      /**
       * On a draft, what can be sold now of the product a sale line sells, in its unit: for a correction, with what its
       * client had already, whatever its expiry. Null for any other line.
       */
      available: z.number().nonnegative().nullable(),
      /**
       * The dispense or the administration this line charges, by its id: such a line can be neither changed nor removed,
       * on a draft either. Null for a service or a sale.
       */
      actId: z.uuid().nullable(),
      /** The price per unit when the line was added: the price list's, or the medicine's per stock unit. */
      unitPriceMinor: MinorUnits.nonnegative(),
      /** Quantity times the unit price, rounded half up to a minor unit. */
      grossMinor: MinorUnits.nonnegative(),
      /** The line's own discount; null without one, and always while the whole invoice has one. */
      discount: GivenDiscount.nullable(),
      /** What the line comes to: the gross less its discount, or less its share of the whole invoice's. */
      totalMinor: MinorUnits.nonnegative(),
    }),
  ),
  /** The lines before any discount. */
  subtotalMinor: MinorUnits.nonnegative(),
  /** The discount on the whole invoice, worked out again when a line changes; null without one. */
  discount: GivenDiscount.nullable(),
  /** Total: the lines' totals added up. */
  totalMinor: MinorUnits.nonnegative(),
  /** Paid: what payments allocated to it (#26); of a draft that corrects an invoice, what was paid of that one. */
  paidMinor: MinorUnits.nonnegative(),
  /** Balance due once issued: the total less what was paid, what Take payment offers. */
  remainderMinor: MinorUnits,
  /** The invoice this one corrects, void since, and why it was corrected; null for any other (#63). */
  replaces: z.object({ id: z.uuid(), number: z.string(), reason: z.string() }).nullable(),
})
export type Invoice = z.infer<typeof Invoice>

/**
 * POST /api/p/{practiceId}/invoices/{invoiceId}/correct request (#63, ADR 0012): the issued invoice turns void and a
 * draft takes its place, under an id the client generates, so a retry changes nothing.
 */
export const InvoiceCorrection = z.object({
  /** The new draft's id, a UUID v7. */
  id: z.uuidv7(),
  /** Why, kept with the void invoice. */
  reason: z.string().trim().min(1).max(200),
})
export type InvoiceCorrection = z.infer<typeof InvoiceCorrection>

/** GET /api/p/{practiceId}/visits/{visitId}/invoice response: the visit's invoice, or null before its first line. */
export const VisitInvoice = z.object({ invoice: Invoice.nullable() })
export type VisitInvoice = z.infer<typeof VisitInvoice>

/**
 * A visit's invoice as Visits today shows it (story 69): none yet, a draft, or issued and unpaid, partly paid (#26) or
 * paid (#26).
 */
export const InvoiceState = z.enum(['none', 'draft', 'unpaid', 'partly_paid', 'paid'])
export type InvoiceState = z.infer<typeof InvoiceState>

/** A client's balance (BL-6): the sum of their ledger, positive as Balance due, negative as a Prepayment. */
export const ClientBalance = z.object({
  /** Whole minor units, signed. */
  amountMinor: MinorUnits,
  currency: Currency,
})
export type ClientBalance = z.infer<typeof ClientBalance>
