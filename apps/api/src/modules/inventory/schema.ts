import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  date,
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
import {
  currencyCode,
  MEDICINE_ROUTES,
  minorUnits,
  STOCK_LOCATION_KINDS,
  STOCK_MOVEMENT_KINDS,
  STOCK_UNITS,
  SUBSTANCE_UNITS,
  sqlList,
} from '../../platform/db/domains.js'
import { location, staffMember, standardColumns } from '../../platform/db/platform-tables.js'

/**
 * The Inventory tables (spec 0002, "Data model sketch": Inventory): `service` (slice 1, #25), `product`,
 * `product_species_dose`, `stock_location`, `lot`, `stock_movement`, `goods_receipt` and `goods_receipt_line` (slice
 * 2, #42; the receipts by ADR 0010), `stock_count`, `stock_count_line`, `stock_transfer` (slice 4). What drizzle-kit
 * does not model is written by hand in the migration: the key to the Patient module's species, the movement trigger,
 * the lot freeze, the deferred check on a receipt line, and the Store of each location that existed.
 * `controlled_drug_entry` is feature 7's (#55; ADR 0011).
 */

/** The key a supplier's document runs into when it is received twice (violatedKeyOf()). */
export const GOODS_RECEIPT_DOCUMENT_KEY = 'goods_receipt_document_idx'

/** What a service is, for the price list's grouping (spec 0002's sketch). */
export const SERVICE_CATEGORIES = ['consultation', 'procedure', 'lab', 'grooming', 'boarding', 'other'] as const

/** The consent a service needs before its line is issued (slice 8 checks it; nothing sets it yet). */
export const CONSENT_SCOPES = ['surgery', 'anaesthesia', 'euthanasia', 'procedure'] as const

/**
 * A service on the price list (docs/domain.md §7.3: Service), mutable: the clinic edits it and retires it with
 * `active`, never deleting it (IN-6). Loaded by `load-services` and kept under Settings (#105). Its price is integer minor
 * units with its currency (IN-4); an invoice line snapshots the names and the price when it is added, so a later price
 * change touches no line (spec 0002, "Value sourcing": Add an invoice line).
 */
export const service = pgTable(
  'service',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    nameAz: text('name_az'),
    nameRu: text('name_ru'),
    nameEn: text('name_en'),
    category: text('category', { enum: SERVICE_CATEGORIES }).notNull(),
    priceMinor: minorUnits('price_minor').notNull(),
    /** drizzle-kit leaves a custom type's default unquoted: the sql default (docs/database.md, "Migrations"). */
    currency: currencyCode('currency').notNull().default(sql`'AZN'`),
    defaultDurationMin: integer('default_duration_min'),
    requiresConsentScope: text('requires_consent_scope', { enum: CONSENT_SCOPES }),
    active: boolean('active').notNull().default(true),
    ...standardColumns(),
  },
  (table) => [
    check('service_name_check', sql`coalesce(${table.nameAz}, ${table.nameRu}, ${table.nameEn}) is not null`),
    check('service_category_check', sql`${table.category} in (${sqlList(SERVICE_CATEGORIES)})`),
    check(
      'service_consent_scope_check',
      sql`${table.requiresConsentScope} is null or ${table.requiresConsentScope} in (${sqlList(CONSENT_SCOPES)})`,
    ),
    check('service_price_check', sql`${table.priceMinor} >= 0`),
    check('service_duration_check', sql`${table.defaultDurationMin} is null or ${table.defaultDurationMin} > 0`),
  ],
)

/** What a product is (spec 0002's sketch): a drug is prescribed or given, a consumable is used up, a retail product is sold. */
export const PRODUCT_KINDS = ['drug', 'consumable', 'retail'] as const

/**
 * Something the clinic uses or sells from stock (docs/domain.md §7.3: Product), mutable: retired with `active`, never
 * deleted (IN-6). Loaded by `load-products` and kept under Settings (#106). Its price is per stock unit, in integer minor
 * units with its currency (IN-4), and an invoice line snapshots it, so a later change touches no line. `concentration`
 * is the active substance in one stock unit (0.5 mg in a millilitre, 50 mg in a tablet), which the dose calculator
 * divides by (RX-5). A controlled product needs a prescription, and every movement of it enters its register
 * (`controlled_drug_entry`); once the product is in use neither that nor its stock unit changes (`freeze_product()`).
 */
export const product = pgTable(
  'product',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    kind: text('kind', { enum: PRODUCT_KINDS }).notNull(),
    nameAz: text('name_az'),
    nameRu: text('name_ru'),
    nameEn: text('name_en'),
    sku: text('sku'),
    stockUnit: text('stock_unit', { enum: STOCK_UNITS }).notNull(),
    /** Stock units in a pack as it is received. */
    packSize: numeric('pack_size', { mode: 'number' }),
    /** As the label says it, "0.5 mg/ml": text for people, never worked with. */
    strength: text('strength'),
    concentration: numeric('concentration', { mode: 'number' }),
    concentrationUnit: text('concentration_unit', { enum: SUBSTANCE_UNITS }),
    isControlled: boolean('is_controlled').notNull(),
    requiresPrescription: boolean('requires_prescription').notNull(),
    minStock: numeric('min_stock', { mode: 'number' }),
    currentPriceMinor: minorUnits('current_price_minor').notNull(),
    currency: currencyCode('currency').notNull().default(sql`'AZN'`),
    active: boolean('active').notNull().default(true),
    notes: text('notes'),
    ...standardColumns(),
  },
  (table) => [
    check('product_name_check', sql`coalesce(${table.nameAz}, ${table.nameRu}, ${table.nameEn}) is not null`),
    check('product_kind_check', sql`${table.kind} in (${sqlList(PRODUCT_KINDS)})`),
    check('product_stock_unit_check', sql`${table.stockUnit} in (${sqlList(STOCK_UNITS)})`),
    check('product_pack_size_check', sql`${table.packSize} is null or ${table.packSize} > 0`),
    check('product_concentration_check', sql`${table.concentration} is null or ${table.concentration} > 0`),
    check(
      'product_concentration_unit_check',
      sql`(${table.concentration} is null) = (${table.concentrationUnit} is null) and (${table.concentrationUnit} is null or ${table.concentrationUnit} in (${sqlList(SUBSTANCE_UNITS)}))`,
    ),
    check('product_controlled_check', sql`${table.requiresPrescription} or not ${table.isControlled}`),
    check('product_min_stock_check', sql`${table.minStock} is null or ${table.minStock} >= 0`),
    check('product_price_check', sql`${table.currentPriceMinor} >= 0`),
  ],
)

/**
 * The usual and the maximum dose of a product for a species and a route (spec 0002's sketch), mutable: what the dose
 * calculator starts from, the maximum a warning and never applied (PT-3). A row without a route covers any route; one
 * row per product, species and route, the missing route counted as one. `species_id` is the Patient module's table, a
 * plain uuid here with its key in the migration.
 */
export const productSpeciesDose = pgTable(
  'product_species_dose',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    productId: uuid('product_id')
      .notNull()
      .references(() => product.id),
    speciesId: uuid('species_id').notNull(),
    route: text('route', { enum: MEDICINE_ROUTES }),
    defaultDosePerKg: numeric('default_dose_per_kg', { mode: 'number' }).notNull(),
    maxDosePerKg: numeric('max_dose_per_kg', { mode: 'number' }),
    doseUnit: text('dose_unit', { enum: SUBSTANCE_UNITS }).notNull(),
    note: text('note'),
    /** False once the clinic took it off the product (#106): the calculator starts from it no more. */
    active: boolean('active').notNull().default(true),
    ...standardColumns(),
  },
  (table) => [
    check(
      'product_species_dose_route_check',
      sql`${table.route} is null or ${table.route} in (${sqlList(MEDICINE_ROUTES)})`,
    ),
    check('product_species_dose_default_check', sql`${table.defaultDosePerKg} > 0`),
    check(
      'product_species_dose_max_check',
      sql`${table.maxDosePerKg} is null or ${table.maxDosePerKg} >= ${table.defaultDosePerKg}`,
    ),
    check('product_species_dose_unit_check', sql`${table.doseUnit} in (${sqlList(SUBSTANCE_UNITS)})`),
    unique('product_species_dose_key').on(table.productId, table.speciesId, table.route).nullsNotDistinct(),
    index('product_species_dose_species_idx').on(table.speciesId),
  ],
)

/**
 * A place within a location where stock is kept (docs/domain.md §7.3: StockLocation), mutable and location scoped
 * (IN-5). Every location starts with one Store, named in the practice's default language: provisioning makes it, and
 * the migration did for the practices that existed.
 */
export const stockLocation = pgTable(
  'stock_location',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id),
    name: text('name').notNull(),
    kind: text('kind', { enum: STOCK_LOCATION_KINDS }).notNull(),
    active: boolean('active').notNull().default(true),
    ...standardColumns(),
  },
  (table) => [
    check('stock_location_kind_check', sql`${table.kind} in (${sqlList(STOCK_LOCATION_KINDS)})`),
    index('stock_location_location_idx').on(table.locationId),
  ],
)

/** A quarantined lot is neither dispensed nor topped up; an exhausted one is at zero, derived (spec 0002, "State machines"). */
export const LOT_STATUSES = ['active', 'quarantined'] as const

/**
 * One manufacturer series of a product at one stock location (docs/domain.md §7.3: Lot, shown as Batch), topped up by
 * later deliveries, so its key is the three together. `quantity_on_hand` is the cached sum of its movements: it starts
 * at zero and only `apply_stock_movement()` changes it, the practice role holding neither INSERT nor UPDATE on the
 * column (table-classes.ts), so request code names the columns it inserts and leaves this one out. Once a movement
 * other than a receipt names the lot, `freeze_lot()` keeps its product, number, expiry and stock location as they are
 * (RX-1). What a delivery cost is on its receipt line.
 */
export const lot = pgTable(
  'lot',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    productId: uuid('product_id')
      .notNull()
      .references(() => product.id),
    lotNumber: text('lot_number').notNull(),
    expiryOn: date('expiry_on').notNull(),
    /** The first delivery. */
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    /** Who made the first delivery. */
    supplier: text('supplier'),
    stockLocationId: uuid('stock_location_id')
      .notNull()
      .references(() => stockLocation.id),
    /** In the product's stock unit. */
    quantityOnHand: numeric('quantity_on_hand', { mode: 'number' }).notNull().default(0),
    status: text('status', { enum: LOT_STATUSES }).notNull().default('active'),
    ...standardColumns(),
  },
  (table) => [
    check('lot_number_check', sql`${table.lotNumber} ~ '\\S'`),
    check('lot_quantity_on_hand_check', sql`${table.quantityOnHand} >= 0`),
    check('lot_status_check', sql`${table.status} in (${sqlList(LOT_STATUSES)})`),
    /** Two deliveries of one series at once meet here, so neither doubles the lot. */
    uniqueIndex('lot_series_idx').on(table.productId, table.lotNumber, table.stockLocationId),
    index('lot_stock_location_idx').on(table.stockLocationId),
  ],
)

/**
 * A delivery taken in (spec 0002's sketch; pulled into slice 2 by ADR 0010), mutable and location scoped (IN-5),
 * naming who received it (IN-1). Written by `receive-stock` and by the receiving screen (#70). A supplier's document
 * is received once, letter case aside, so a rerun never counts stock twice.
 */
export const goodsReceipt = pgTable(
  'goods_receipt',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id),
    supplier: text('supplier'),
    documentNumber: text('document_number'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    receivedBy: uuid('received_by')
      .notNull()
      .references(() => staffMember.id),
    note: text('note'),
    ...standardColumns(),
  },
  (table) => [
    uniqueIndex(GOODS_RECEIPT_DOCUMENT_KEY).on(sql`lower(${table.supplier})`, sql`lower(${table.documentNumber})`),
    index('goods_receipt_location_idx').on(table.locationId),
    index('goods_receipt_received_by_idx').on(table.receivedBy),
  ],
)

/**
 * What a delivery brought of one lot (spec 0002's sketch), append only: the lot it made or topped up, the quantity in
 * stock units and what the whole of it cost, null when the cost is not known (the cost per unit is derived, since 7.5
 * qəpik a tablet is no integer). The deferred `assert_goods_receipt()` refuses a commit without its one receipt
 * movement, of the same lot and quantity.
 */
export const goodsReceiptLine = pgTable(
  'goods_receipt_line',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    goodsReceiptId: uuid('goods_receipt_id')
      .notNull()
      .references(() => goodsReceipt.id),
    productId: uuid('product_id')
      .notNull()
      .references(() => product.id),
    lotId: uuid('lot_id')
      .notNull()
      .references(() => lot.id),
    quantity: numeric('quantity', { mode: 'number' }).notNull(),
    costTotalMinor: minorUnits('cost_total_minor'),
    currency: currencyCode('currency').notNull().default(sql`'AZN'`),
    ...standardColumns(),
  },
  (table) => [
    check('goods_receipt_line_quantity_check', sql`${table.quantity} > 0`),
    check('goods_receipt_line_cost_check', sql`${table.costTotalMinor} is null or ${table.costTotalMinor} >= 0`),
    index('goods_receipt_line_receipt_idx').on(table.goodsReceiptId),
    index('goods_receipt_line_product_idx').on(table.productId),
    index('goods_receipt_line_lot_idx').on(table.lotId),
  ],
)

/**
 * Part of a batch moved to another place (docs/domain.md §7.3: StockTransfer; #71; ADR 0013), of the same branch or of
 * another, append only: moving it back is another transfer. Its `location_id` is the source's (IN-5).
 * `check_stock_transfer()` takes two lots of one series at two places, neither set aside, and the deferred
 * `assert_transfer()` refuses a commit without its two movements.
 */
export const stockTransfer = pgTable(
  'stock_transfer',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id),
    fromLotId: uuid('from_lot_id')
      .notNull()
      .references(() => lot.id),
    toLotId: uuid('to_lot_id')
      .notNull()
      .references(() => lot.id),
    /** In the product's stock unit. */
    quantity: numeric('quantity', { mode: 'number' }).notNull(),
    movedBy: uuid('moved_by')
      .notNull()
      .references(() => staffMember.id),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    ...standardColumns(),
  },
  (table) => [
    check('stock_transfer_quantity_check', sql`${table.quantity} > 0`),
    check('stock_transfer_occurred_at_check', sql`${table.occurredAt} <= now()`),
    index('stock_transfer_location_idx').on(table.locationId),
    index('stock_transfer_from_lot_idx').on(table.fromLotId),
    index('stock_transfer_to_lot_idx').on(table.toLotId),
    index('stock_transfer_moved_by_idx').on(table.movedBy),
  ],
)

export const STOCK_COUNT_STATUSES = ['open', 'closed'] as const

/**
 * A count of one place (docs/domain.md §7.3: StockCount; #72; ADR 0013), frozen once closed. A place has one open count
 * at most; it stays open while the clinic works, over as many sittings as it takes. `reason` is why what was counted
 * differs, on every movement the close writes.
 */
export const stockCount = pgTable(
  'stock_count',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id),
    stockLocationId: uuid('stock_location_id')
      .notNull()
      .references(() => stockLocation.id),
    status: text('status', { enum: STOCK_COUNT_STATUSES }).notNull().default('open'),
    openedBy: uuid('opened_by')
      .notNull()
      .references(() => staffMember.id),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    closedBy: uuid('closed_by').references(() => staffMember.id),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    reason: text('reason'),
    ...standardColumns(),
  },
  (table) => [
    check('stock_count_status_check', sql`${table.status} in (${sqlList(STOCK_COUNT_STATUSES)})`),
    check(
      'stock_count_closed_check',
      sql`(${table.status} = 'closed') = (${table.closedBy} is not null) and (${table.closedBy} is null) = (${table.closedAt} is null)`,
    ),
    check('stock_count_reason_check', sql`${table.reason} ~ '\\S'`),
    uniqueIndex('stock_count_open_idx').on(table.stockLocationId).where(sql`${table.status} = 'open'`),
    index('stock_count_location_idx').on(table.locationId),
    index('stock_count_stock_location_idx').on(table.stockLocationId),
    index('stock_count_opened_by_idx').on(table.openedBy),
    index('stock_count_closed_by_idx').on(table.closedBy),
  ],
)

/**
 * What was counted of one batch (#72; ADR 0013), frozen with its count. `expected` is the lot's balance at the moment
 * `counted` was saved, which `read_expected()` reads under the lot's lock whatever the statement says; a number cleared
 * leaves both empty. The deferred `assert_stock_count()` refuses a closed count without a movement of the difference
 * for each line that differs, or with one for any other.
 */
export const stockCountLine = pgTable(
  'stock_count_line',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    stockCountId: uuid('stock_count_id')
      .notNull()
      .references(() => stockCount.id),
    lotId: uuid('lot_id')
      .notNull()
      .references(() => lot.id),
    /** In the product's stock unit, as `counted`. */
    expected: numeric('expected', { mode: 'number' }),
    counted: numeric('counted', { mode: 'number' }),
    ...standardColumns(),
  },
  (table) => [
    check('stock_count_line_counted_check', sql`${table.counted} >= 0`),
    check('stock_count_line_expected_check', sql`(${table.expected} is null) = (${table.counted} is null)`),
    uniqueIndex('stock_count_line_lot_idx').on(table.stockCountId, table.lotId),
    index('stock_count_line_lot_fk_idx').on(table.lotId),
  ],
)

/**
 * A change to a lot's balance (docs/domain.md §7.3: StockMovement), append only and location scoped (IN-5): a
 * correction is another movement. `apply_stock_movement()` adds the signed delta to the lot under a row lock as the
 * row is written (RX-3), refusing a location that is not the lot's and a balance below zero. A receipt names its
 * receipt line, a dispense its event (#45), an administration itself (#46), a transfer its row (#71), a count its line
 * (#72), and a sale and what comes back of it the invoice line that sold it (#76; ADR 0014), and nothing else does. A write
 * off and a count say why (ADR 0013). A transfer has two movements, one in and one out; a sale one for each lot it took
 * from, and as many returns.
 * `dispense_event_id` and `administration_id` are the Prescription & Dispensing module's tables and `invoice_line_id`
 * the Billing module's: plain uuids here, their keys in the migration.
 */
export const stockMovement = pgTable(
  'stock_movement',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id),
    lotId: uuid('lot_id')
      .notNull()
      .references(() => lot.id),
    /** In the product's stock unit: what came in is positive, what left negative. */
    quantityDelta: numeric('quantity_delta', { mode: 'number' }).notNull(),
    kind: text('kind', { enum: STOCK_MOVEMENT_KINDS }).notNull(),
    reason: text('reason'),
    goodsReceiptLineId: uuid('goods_receipt_line_id').references(() => goodsReceiptLine.id),
    dispenseEventId: uuid('dispense_event_id'),
    administrationId: uuid('administration_id'),
    stockTransferId: uuid('stock_transfer_id').references(() => stockTransfer.id),
    stockCountLineId: uuid('stock_count_line_id').references(() => stockCountLine.id),
    invoiceLineId: uuid('invoice_line_id'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    ...standardColumns(),
  },
  (table) => [
    check('stock_movement_quantity_check', sql`${table.quantityDelta} <> 0`),
    check('stock_movement_kind_check', sql`${table.kind} in (${sqlList(STOCK_MOVEMENT_KINDS)})`),
    check(
      'stock_movement_reference_check',
      sql`(${table.kind} = 'receipt') = (${table.goodsReceiptLineId} is not null) and (${table.kind} = 'dispense') = (${table.dispenseEventId} is not null) and (${table.kind} = 'administration') = (${table.administrationId} is not null) and (${table.kind} = 'transfer') = (${table.stockTransferId} is not null) and (${table.kind} = 'count') = (${table.stockCountLineId} is not null) and (${table.kind} in ('sale', 'return')) = (${table.invoiceLineId} is not null)`,
    ),
    check(
      'stock_movement_sale_check',
      sql`(${table.kind} <> 'sale' or ${table.quantityDelta} < 0) and (${table.kind} <> 'return' or ${table.quantityDelta} > 0)`,
    ),
    check(
      'stock_movement_reason_check',
      sql`${table.kind} not in ('count', 'write_off') or coalesce(${table.reason}, '') ~ '\\S'`,
    ),
    check('stock_movement_occurred_at_check', sql`${table.occurredAt} <= now()`),
    uniqueIndex('stock_movement_goods_receipt_line_idx').on(table.goodsReceiptLineId),
    uniqueIndex('stock_movement_dispense_event_idx').on(table.dispenseEventId),
    uniqueIndex('stock_movement_administration_idx').on(table.administrationId),
    uniqueIndex('stock_movement_transfer_idx').on(table.stockTransferId, sql`(${table.quantityDelta} > 0)`),
    uniqueIndex('stock_movement_count_line_idx').on(table.stockCountLineId),
    index('stock_movement_invoice_line_idx').on(table.invoiceLineId),
    index('stock_movement_lot_idx').on(table.lotId),
    index('stock_movement_location_idx').on(table.locationId),
  ],
)

/**
 * The controlled drug register (docs/domain.md §8.3, RX-4; #55; ADR 0011), function written: an entry for every
 * movement of a controlled product, which `register_controlled_movement()` writes as the movement is inserted, so
 * nobody can forget one, and nobody may add, change or delete one. Numbered without gaps per product and location, with
 * the balance of all its lots there after it. A dispense and an administration carry their visit and patient (RX-2),
 * the other modules' tables: plain uuids here, their keys in the migration. `signed_by` is who acted (IN-1).
 */
export const controlledDrugEntry = pgTable(
  'controlled_drug_entry',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    locationId: uuid('location_id')
      .notNull()
      .references(() => location.id),
    productId: uuid('product_id')
      .notNull()
      .references(() => product.id),
    entryNo: bigint('entry_no', { mode: 'number' }).notNull(),
    kind: text('kind', { enum: STOCK_MOVEMENT_KINDS }).notNull(),
    lotId: uuid('lot_id')
      .notNull()
      .references(() => lot.id),
    stockMovementId: uuid('stock_movement_id')
      .notNull()
      .references(() => stockMovement.id),
    /** In the product's stock unit: what came in is positive, what left negative. */
    quantityDelta: numeric('quantity_delta', { mode: 'number' }).notNull(),
    balanceAfter: numeric('balance_after', { mode: 'number' }).notNull(),
    encounterId: uuid('encounter_id'),
    patientId: uuid('patient_id'),
    signedBy: uuid('signed_by')
      .notNull()
      .references(() => staffMember.id),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    ...standardColumns(),
  },
  (table) => [
    check('controlled_drug_entry_number_check', sql`${table.entryNo} > 0`),
    check('controlled_drug_entry_balance_check', sql`${table.balanceAfter} >= 0`),
    check(
      'controlled_drug_entry_visit_check',
      sql`(${table.kind} in ('dispense', 'administration')) = (${table.encounterId} is not null) and (${table.encounterId} is null) = (${table.patientId} is null)`,
    ),
    uniqueIndex('controlled_drug_entry_number_idx').on(table.productId, table.locationId, table.entryNo),
    uniqueIndex('controlled_drug_entry_movement_idx').on(table.stockMovementId),
    index('controlled_drug_entry_location_idx').on(table.locationId),
    index('controlled_drug_entry_lot_idx').on(table.lotId),
    index('controlled_drug_entry_encounter_idx').on(table.encounterId),
    index('controlled_drug_entry_patient_idx').on(table.patientId),
    index('controlled_drug_entry_signed_by_idx').on(table.signedBy),
  ],
)
