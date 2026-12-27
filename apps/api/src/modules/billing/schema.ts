import { sql } from 'drizzle-orm'
import {
  type AnyPgColumn,
  bigint,
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { currencyCode, minorUnits, PAYMENT_METHODS, sqlList } from '../../platform/db/domains.js'
import { importBatchId, location, staffMember, standardColumns } from '../../platform/db/platform-tables.js'

/**
 * The Billing & Payments tables (spec 0002, "Data model sketch": Billing and Payments): `invoice_number_seq`,
 * `invoice`, `invoice_line` and `ledger_entry` with the `client_balance` view and `next_invoice_number()` (#25),
 * `payment` and `payment_allocation` (#26), `fiscal_receipt` (#62), `cash_day_close` (slice 3), `estimate`, `estimate_line`,
 * `estimate_approval` (slice 8). What drizzle-kit does not model is written by hand in the migration: the keys to the
 * Client, Patient, Clinical Record and Inventory modules' tables, the view, the numbering function, the freeze of an
 * issued invoice and its lines, and the deferred checks at issue and at payment (BL-6). Billing never reads clinical
 * internals (BL-2): an invoice stores the visit, patient and client ids it is given.
 */

/** The one counter row's constant id (the nil UUID), as practice_settings keeps its one row. */
export const INVOICE_NUMBER_SEQ_ID = '00000000-0000-0000-0000-000000000000'

/**
 * The counter invoice numbers come from (spec 0002 names it `invoice_number_seq`): one row, seeded by the migration
 * that creates it, advanced only by `next_invoice_number()` under the row's lock in the issuing transaction. A Postgres
 * sequence would lose the value a rolled back issue took, and the numbers are gapless (spec 0002, "Value sourcing":
 * Issue an invoice). Function written: the practice role reads it and never writes it.
 */
export const invoiceNumberSeq = pgTable(
  'invoice_number_seq',
  {
    id: uuid('id').primaryKey().default(INVOICE_NUMBER_SEQ_ID),
    /** The number the last issued invoice took; 0 before the first. */
    lastValue: bigint('last_value', { mode: 'bigint' }).notNull().default(sql`0`),
    ...standardColumns(),
  },
  (table) => [
    check('invoice_number_seq_single_row', sql`${table.id} = ${sql.raw(`'${INVOICE_NUMBER_SEQ_ID}'`)}`),
    check('invoice_number_seq_last_value_check', sql`${table.lastValue} >= 0`),
  ],
)

/** draft while lines are added; issued (frozen, charged); void (corrected, #63) and discarded (a cancelled visit's draft) are final. */
export const INVOICE_STATUSES = ['draft', 'issued', 'void', 'discarded'] as const

/**
 * An invoice (docs/domain.md §7.3), location scoped (IN-5) and frozen by status: once issued, void or discarded, the
 * freeze_record() trigger refuses every change, and lock_parent() its lines' (BL-6). Issue gives it the next number
 * and `issued_at` in one statement, and the deferred `assert_invoice()` refuses a commit that leaves an issued invoice
 * without exactly one charge `ledger_entry` equal to its live lines' total, or with no live line. Needs neither a
 * patient nor a visit (BL-1). `client_id`, `patient_id` and `encounter_id` are other modules' tables: plain uuids here,
 * their keys in the migration. One live invoice per visit (the grilling's money cut): an issued one is only ever voided
 * with its replacement, a draft that takes its lines (ADR 0012), which the deferred `assert_void()` holds, with the
 * charge reversed and what was paid of it released (#63). `due_on`, `admission_id`, `boarding_stay_id`, `appointment_id`
 * and `estimate_id` (slices 8, 10, 5) arrive as nullable forward columns with the work that sets them.
 */
export const invoice = pgTable(
  'invoice',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id),
    /** Gapless per practice, from next_invoice_number() at issue; null while a draft. */
    number: text('number'),
    clientId: uuid('client_id'),
    patientId: uuid('patient_id'),
    encounterId: uuid('encounter_id'),
    status: text('status', { enum: INVOICE_STATUSES }).notNull().default('draft'),
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    currency: currencyCode('currency').notNull().default(sql`'AZN'`),
    /**
     * The discount on the whole invoice while it stands (ADR 0012): a percentage or an amount, with its reason. The
     * lines carry what it comes to; these say how to work that out again when a line changes.
     */
    discountPercent: numeric('discount_percent', { mode: 'number' }),
    discountMinor: minorUnits('discount_minor'),
    discountReason: text('discount_reason'),
    /** Why it was corrected, and the invoice in its place; set when it turns void (#63). */
    voidReason: text('void_reason'),
    /** Its key is in the migration, checked at commit: the void one leaves its place before the new one takes it. */
    replacedByInvoiceId: uuid('replaced_by_invoice_id'),
    ...standardColumns(),
  },
  (table) => [
    check(
      'invoice_void_check',
      sql`case when ${table.status} = 'void' then coalesce(${table.voidReason}, '') ~ '\\S' and ${table.replacedByInvoiceId} is not null else num_nonnulls(${table.voidReason}, ${table.replacedByInvoiceId}) = 0 end`,
    ),
    uniqueIndex('invoice_replaced_by_idx').on(table.replacedByInvoiceId),
    check(
      'invoice_discount_check',
      sql`num_nonnulls(${table.discountPercent}, ${table.discountMinor}) <= 1 and ${table.discountPercent} > 0 and ${table.discountPercent} <= 100 and ${table.discountMinor} > 0`,
    ),
    check(
      'invoice_discount_reason_check',
      sql`case when ${table.discountPercent} is null and ${table.discountMinor} is null then ${table.discountReason} is null else coalesce(${table.discountReason}, '') ~ '\\S' end`,
    ),
    check('invoice_status_check', sql`${table.status} in (${sqlList(INVOICE_STATUSES)})`),
    /** Issued and void invoices carry their number and when they were issued; a draft or a discarded one neither. */
    check(
      'invoice_issued_check',
      sql`(${table.status} in ('issued', 'void')) = (${table.issuedAt} is not null) and (${table.issuedAt} is null) = (${table.number} is null)`,
    ),
    uniqueIndex('invoice_number_idx').on(table.number),
    uniqueIndex('invoice_encounter_live_idx').on(table.encounterId).where(sql`${table.status} in ('draft', 'issued')`),
    index('invoice_location_idx').on(table.locationId),
    index('invoice_client_idx').on(table.clientId),
    index('invoice_patient_idx').on(table.patientId),
    index('invoice_encounter_idx').on(table.encounterId),
  ],
)

/** What a line charges for (spec 0002's sketch); a service (feature 5), a dispense (#45) or what was given in the room (#46), the rest arrive with their slices. */
export const INVOICE_LINE_KINDS = [
  'service',
  'dispense',
  'sale',
  'administration',
  'boarding_night',
  'lab_test',
  'other',
] as const

/**
 * A line of an invoice (docs/domain.md §7.3: InvoiceLine), frozen with its invoice (lock_parent()). Its references and
 * snapshots are fixed at insert, so while the invoice is a draft only `quantity`, the discount, `total_minor` and
 * `sort` change and `removed_at` is set once (set_once() with its `free:` columns); a removed line is excluded from totals. The names
 * and the unit price are snapshots of the service at the time (spec 0002, "Value sourcing": Add an invoice line), so a
 * later price change touches no line. `total_minor` is `quantity` times `unit_price_minor`, rounded half up, minus
 * `discount_minor` (a check): the line's own discount, with the size it was given as (`discount_percent` or `discount_given_minor`), or its share
 * of the whole invoice's (#60, ADR 0012). The line of a dispense (#45) or of an
 * administration (#46) names it, its product and its lot: the deferred assert_dispense() and assert_administration()
 * keep it on the invoice, at the quantity taken from stock. The line of a product sold (#76, ADR 0014) names the product
 * and no lot: the deferred assert_sale() holds its stock movements to its quantity once the invoice is issued. `service_id`, `product_id`, `lot_id`, `dispense_event_id`
 * and `administration_id` are the Inventory and the Prescription & Dispensing modules' tables, plain uuids here with
 * their keys in the migration; `lab_order_id` (slice 9) arrives as a nullable forward column.
 */
export const invoiceLine = pgTable(
  'invoice_line',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoice.id),
    kind: text('kind', { enum: INVOICE_LINE_KINDS }).notNull(),
    serviceId: uuid('service_id'),
    productId: uuid('product_id'),
    lotId: uuid('lot_id'),
    dispenseEventId: uuid('dispense_event_id'),
    administrationId: uuid('administration_id'),
    descriptionAz: text('description_az'),
    descriptionRu: text('description_ru'),
    descriptionEn: text('description_en'),
    quantity: numeric('quantity', { mode: 'number' }).notNull(),
    /** The price per unit when the line was added: the price list's, or a product's per stock unit. */
    unitPriceMinor: minorUnits('unit_price_minor').notNull(),
    /** Set when the line's own discount is a percentage, which follows its quantity. */
    discountPercent: numeric('discount_percent', { mode: 'number' }),
    /** Set when it is an amount: the amount as given, which `discount_minor` holds to what the line comes to. */
    discountGivenMinor: minorUnits('discount_given_minor'),
    discountMinor: minorUnits('discount_minor').notNull().default(sql`0`),
    discountReason: text('discount_reason'),
    totalMinor: minorUnits('total_minor').notNull(),
    /** Null until OPEN-7 and VAT are answered. */
    taxRate: numeric('tax_rate', { mode: 'number' }),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    sort: integer('sort').notNull(),
    ...standardColumns(),
  },
  (table) => [
    check('invoice_line_kind_check', sql`${table.kind} in (${sqlList(INVOICE_LINE_KINDS)})`),
    check('invoice_line_service_check', sql`${table.kind} <> 'service' or ${table.serviceId} is not null`),
    /** The line of a medicine names what it charges for, and its product and lot; no other line does the first. */
    check(
      'invoice_line_dispense_check',
      sql`(${table.kind} = 'dispense') = (${table.dispenseEventId} is not null) and (${table.kind} <> 'dispense' or (${table.productId} is not null and ${table.lotId} is not null))`,
    ),
    check(
      'invoice_line_administration_check',
      sql`(${table.kind} = 'administration') = (${table.administrationId} is not null) and (${table.kind} <> 'administration' or (${table.productId} is not null and ${table.lotId} is not null))`,
    ),
    /** What a sale takes from stock is its movements', from as many lots as it needs (ADR 0014). */
    check(
      'invoice_line_sale_check',
      sql`${table.kind} <> 'sale' or (${table.productId} is not null and ${table.lotId} is null)`,
    ),
    check(
      'invoice_line_description_check',
      sql`coalesce(${table.descriptionAz}, ${table.descriptionRu}, ${table.descriptionEn}) is not null`,
    ),
    check('invoice_line_quantity_check', sql`${table.quantity} > 0`),
    check('invoice_line_unit_price_check', sql`${table.unitPriceMinor} >= 0`),
    check(
      'invoice_line_discount_check',
      sql`${table.discountMinor} >= 0 and ${table.discountMinor} <= round(${table.quantity} * ${table.unitPriceMinor})`,
    ),
    check(
      'invoice_line_discount_given_check',
      sql`num_nonnulls(${table.discountPercent}, ${table.discountGivenMinor}) <= 1 and ${table.discountGivenMinor} > 0`,
    ),
    check('invoice_line_discount_percent_check', sql`${table.discountPercent} > 0 and ${table.discountPercent} <= 100`),
    check(
      'invoice_line_discount_reason_check',
      sql`${table.discountMinor} = 0 or coalesce(${table.discountReason}, '') ~ '\\S'`,
    ),
    /** Rounded half up to a minor unit (spec 0002, "Value sourcing": Issue an invoice); round() on numeric rounds half away from zero, which is half up for a positive amount. */
    check(
      'invoice_line_total_check',
      sql`${table.totalMinor} = round(${table.quantity} * ${table.unitPriceMinor}) - ${table.discountMinor}`,
    ),
    index('invoice_line_invoice_idx').on(table.invoiceId),
    index('invoice_line_service_idx').on(table.serviceId),
    index('invoice_line_product_idx').on(table.productId),
    index('invoice_line_lot_idx').on(table.lotId),
    /** Charged once on an invoice, and on one live invoice: assert_dispense() and assert_administration() (ADR 0012). */
    uniqueIndex('invoice_line_dispense_event_idx').on(table.dispenseEventId, table.invoiceId),
    uniqueIndex('invoice_line_administration_idx').on(table.administrationId, table.invoiceId),
  ],
)

/** What moves a client's balance (spec 0002's sketch); feature 5 writes charges (#25) and payments (#26). */
export const LEDGER_ENTRY_KINDS = [
  'charge',
  'charge_reversal',
  'payment',
  'refund',
  'adjustment',
  'opening_balance',
  'write_off',
] as const

/**
 * The client ledger (docs/domain.md §7.3: LedgerEntry; BL-6), append only: a debt is the sum of these rows
 * (`client_balance`), never a stored balance, and a correction is a new row. Signed: a charge is positive, a payment
 * negative. A charge, its reversal and a write off name their invoice, and a payment or a refund its payment and
 * nothing else does (checks); one entry at most names a payment (a unique index), and the deferred `assert_payment()`
 * refuses a commit that leaves a payment without it (#26). An opening balance is an old debt an import brought in, one
 * for a client and above zero, which payments settle as they do an invoice (#111, ADR 0021). `client_id` is the
 * Client module's table, a plain uuid here with its key in the migration; an entry without a client (a counter sale)
 * is in no balance.
 */
export const ledgerEntry = pgTable(
  'ledger_entry',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    clientId: uuid('client_id'),
    kind: text('kind', { enum: LEDGER_ENTRY_KINDS }).notNull(),
    amountMinor: minorUnits('amount_minor').notNull(),
    currency: currencyCode('currency').notNull().default(sql`'AZN'`),
    invoiceId: uuid('invoice_id').references(() => invoice.id),
    paymentId: uuid('payment_id').references(() => payment.id),
    note: text('note'),
    importBatchId: importBatchId(),
    /**
     * When the debt moved: the database clock for a charge at issue. Never in the future (the CHECK); no back dating
     * window (assert_backdate_limit()), which is for events a staff member enters.
     */
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    ...standardColumns(),
  },
  (table) => [
    check('ledger_entry_kind_check', sql`${table.kind} in (${sqlList(LEDGER_ENTRY_KINDS)})`),
    check(
      'ledger_entry_invoice_check',
      sql`${table.kind} not in ('charge', 'charge_reversal', 'write_off') or ${table.invoiceId} is not null`,
    ),
    check(
      'ledger_entry_payment_check',
      sql`(${table.kind} in ('payment', 'refund')) = (${table.paymentId} is not null)`,
    ),
    check(
      'ledger_entry_opening_balance_check',
      sql`(${table.kind} = 'opening_balance') = (${table.importBatchId} is not null) and (${table.kind} <> 'opening_balance' or (${table.clientId} is not null and ${table.invoiceId} is null and ${table.amountMinor} > 0))`,
    ),
    check('ledger_entry_occurred_at_check', sql`${table.occurredAt} <= now()`),
    index('ledger_entry_client_idx').on(table.clientId),
    index('ledger_entry_invoice_idx').on(table.invoiceId),
    index('ledger_entry_import_batch_idx').on(table.importBatchId),
    uniqueIndex('ledger_entry_payment_idx').on(table.paymentId),
    uniqueIndex('ledger_entry_opening_balance_idx').on(table.clientId).where(sql`${table.kind} = 'opening_balance'`),
    /** An invoice is voided once. */
    uniqueIndex('ledger_entry_charge_reversal_idx').on(table.invoiceId).where(sql`${table.kind} = 'charge_reversal'`),
  ],
)

/**
 * Money taken from a client (docs/domain.md §7.3: Payment; BL-5), append only and location scoped (IN-5): never
 * changed, a refund being a negative payment of its own that names the one it gives back (#63, ADR 0012). `occurred_at` is the database clock when it was
 * taken, never in the future (the CHECK) and within the back dating window (assert_backdate_limit()); `business_date`
 * is that instant's day in the practice's time zone, or the next when that one is closed (ADR 0012), written by the
 * handler: the day `cash_day_close` counts it in, refused once it is closed (vetora.day_closed). Its ledger entry moves the
 * client's balance: the deferred `assert_payment()` refuses a commit without exactly one, of the payment's client and
 * currency and its amount negated. `client_id` is the Client module's table, a plain uuid here with its key in the
 * migration; a counter sale's payment has none. What is
 * refunded of a payment and what it settles never exceed it, and a refund settles nothing: the deferred `assert_refund()`.
 */
export const payment = pgTable(
  'payment',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id),
    clientId: uuid('client_id'),
    method: text('method', { enum: PAYMENT_METHODS }).notNull(),
    /** Positive; a refund is negative. */
    amountMinor: minorUnits('amount_minor').notNull(),
    currency: currencyCode('currency').notNull().default(sql`'AZN'`),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    businessDate: date('business_date').notNull(),
    /** The cash handed over, when it was written down: what is above the amount is the change (#61, ADR 0012). */
    receivedMinor: minorUnits('received_minor'),
    /** The payment a refund gives back, whole or in part; null for a payment. */
    refundOfPaymentId: uuid('refund_of_payment_id').references((): AnyPgColumn => payment.id),
    /** Why it was refunded. */
    note: text('note'),
    receivedBy: uuid('received_by')
      .notNull()
      .references(() => staffMember.id),
    ...standardColumns(),
  },
  (table) => [
    check('payment_method_check', sql`${table.method} in (${sqlList(PAYMENT_METHODS)})`),
    check('payment_amount_check', sql`${table.amountMinor} <> 0`),
    check(
      'payment_received_check',
      sql`${table.receivedMinor} is null or (${table.method} = 'cash' and ${table.amountMinor} > 0 and ${table.receivedMinor} >= ${table.amountMinor})`,
    ),
    check('payment_refund_check', sql`(${table.amountMinor} < 0) = (${table.refundOfPaymentId} is not null)`),
    check('payment_refund_note_check', sql`${table.refundOfPaymentId} is null or coalesce(${table.note}, '') ~ '\\S'`),
    check('payment_occurred_at_check', sql`${table.occurredAt} <= now()`),
    /** A location's day, which the day close sums (slice 3). */
    index('payment_location_day_idx').on(table.locationId, table.businessDate),
    index('payment_client_idx').on(table.clientId),
    index('payment_refund_of_payment_idx').on(table.refundOfPaymentId),
    index('payment_received_by_idx').on(table.receivedBy),
  ],
)

/**
 * What a payment paid (docs/domain.md §7.3: PaymentAllocation), append only: a payment settles one invoice or several,
 * and what no invoice has taken yet is the client's Prepayment (#61). The deferred `assert_allocation()` keeps, at commit, each invoice's
 * allocations between zero and its total and each payment's within its amount, and refuses an allocation to an
 * invoice that is not issued or of another client or currency; it locks the invoice and the payment first, so two
 * payments committing at once are counted one after the other (the handler also locks the invoice before it writes).
 * A negative allocation releases one, whole or in part, of the same payment and invoice (a composite key), when the
 * payment is refunded or the invoice corrected (#63); it never releases more than it settled (`assert_allocation()`).
 */
export const paymentAllocation = pgTable(
  'payment_allocation',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payment.id),
    /** What it settles: an invoice, or the client's opening debt (ADR 0021), one of the two. */
    invoiceId: uuid('invoice_id').references(() => invoice.id),
    openingEntryId: uuid('opening_entry_id').references(() => ledgerEntry.id),
    amountMinor: minorUnits('amount_minor').notNull(),
    /** The allocation a negative one releases. */
    reversesAllocationId: uuid('reverses_allocation_id'),
    /** The import whose opening debt an earlier payment settled as it came in. */
    importBatchId: importBatchId(),
    ...standardColumns(),
  },
  (table) => [
    check('payment_allocation_of_check', sql`num_nonnulls(${table.invoiceId}, ${table.openingEntryId}) = 1`),
    check('payment_allocation_amount_check', sql`${table.amountMinor} <> 0`),
    check(
      'payment_allocation_reverses_check',
      sql`(${table.amountMinor} < 0) = (${table.reversesAllocationId} is not null)`,
    ),
    unique('payment_allocation_payment_invoice_key').on(table.id, table.paymentId, table.invoiceId),
    foreignKey({
      name: 'payment_allocation_reverses_fkey',
      columns: [table.reversesAllocationId, table.paymentId, table.invoiceId],
      foreignColumns: [table.id, table.paymentId, table.invoiceId],
    }),
    /** The key above holds no row without an invoice. */
    unique('payment_allocation_payment_opening_key').on(table.id, table.paymentId, table.openingEntryId),
    foreignKey({
      name: 'payment_allocation_reverses_opening_fkey',
      columns: [table.reversesAllocationId, table.paymentId, table.openingEntryId],
      foreignColumns: [table.id, table.paymentId, table.openingEntryId],
    }),
    index('payment_allocation_reverses_idx').on(table.reversesAllocationId),
    index('payment_allocation_payment_idx').on(table.paymentId),
    index('payment_allocation_import_batch_idx').on(table.importBatchId),
    index('payment_allocation_invoice_idx').on(table.invoiceId),
    index('payment_allocation_opening_entry_idx').on(table.openingEntryId),
  ],
)

/**
 * The number of the fiscal receipt the clinic's own cash register printed for a payment (docs/domain.md §7.3:
 * FiscalReceipt; BL-4, OPEN-7; #62), recorded with the payment or later, append only: a wrong number is corrected by a
 * new row that names the one it replaces, and the current one is the one nothing replaces (ADR 0012). A payment has one
 * first receipt, and each is replaced once, by another of the same payment, so one is current.
 */
export const fiscalReceipt = pgTable(
  'fiscal_receipt',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payment.id),
    number: text('number').notNull(),
    /** What it was printed for: the payment's amount and currency. */
    amountMinor: minorUnits('amount_minor').notNull(),
    currency: currencyCode('currency').notNull(),
    /** When its number was recorded, by whoever `created_by` names. */
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
    replacesFiscalReceiptId: uuid('replaces_fiscal_receipt_id'),
    ...standardColumns(),
  },
  (table) => [
    check('fiscal_receipt_number_check', sql`${table.number} ~ '\\S'`),
    check('fiscal_receipt_replaces_check', sql`${table.replacesFiscalReceiptId} <> ${table.id}`),
    index('fiscal_receipt_location_idx').on(table.locationId),
    uniqueIndex('fiscal_receipt_first_idx').on(table.paymentId).where(sql`${table.replacesFiscalReceiptId} is null`),
    uniqueIndex('fiscal_receipt_replaces_idx').on(table.replacesFiscalReceiptId),
    unique('fiscal_receipt_payment_id_key').on(table.paymentId, table.id),
    foreignKey({
      name: 'fiscal_receipt_replaces_fkey',
      columns: [table.replacesFiscalReceiptId, table.paymentId],
      foreignColumns: [table.id, table.paymentId],
    }),
  ],
)

/**
 * A day of the till counted and closed at a location (#64; spec #59; ADR 0012), append only: once per location and day.
 * `check_day_close()` holds the location's row while it adds up the day's payments and refuses totals that are not
 * theirs (vetora.wrong_day_totals) or a day that has not come (vetora.day_to_come); a payment written after it is in
 * another day (vetora.day_closed).
 */
export const cashDayClose = pgTable(
  'cash_day_close',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id),
    businessDate: date('business_date').notNull(),
    currency: currencyCode('currency').notNull().default(sql`'AZN'`),
    /** The day's cash payments less its cash refunds. */
    expectedCashMinor: minorUnits('expected_cash_minor').notNull(),
    countedCashMinor: minorUnits('counted_cash_minor').notNull(),
    cardTotalMinor: minorUnits('card_total_minor').notNull(),
    transferTotalMinor: minorUnits('transfer_total_minor').notNull(),
    /** Counted less expected: below zero when cash is missing. */
    differenceMinor: minorUnits('difference_minor').notNull(),
    closedBy: uuid('closed_by')
      .notNull()
      .references(() => staffMember.id),
    closedAt: timestamp('closed_at', { withTimezone: true }).notNull().defaultNow(),
    note: text('note'),
    ...standardColumns(),
  },
  (table) => [
    check('cash_day_close_counted_check', sql`${table.countedCashMinor} >= 0`),
    check(
      'cash_day_close_difference_check',
      sql`${table.differenceMinor} = ${table.countedCashMinor} - ${table.expectedCashMinor}`,
    ),
    check('cash_day_close_note_check', sql`${table.note} ~ '\\S'`),
    uniqueIndex('cash_day_close_day_idx').on(table.locationId, table.businessDate),
    index('cash_day_close_closed_by_idx').on(table.closedBy),
  ],
)
