import { and, asc, desc, eq, gte, lt, lte, max, min, sql } from 'drizzle-orm'
import { practiceDayOf, staffMember } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { controlledDrugEntry, goodsReceipt, goodsReceiptLine, lot, product, stockMovement } from './schema.js'

/**
 * The controlled drug register as it is read (RX-4; ADR 0011; spec #54, "Contracts and routes"; #56), per drug at the
 * request's location (IN-5). Nothing here writes: the database adds an entry with each movement
 * (register_controlled_movement()).
 */

/** The practice's controlled drugs, inactive ones too, each with the balance of its register at the request's location. */
export async function controlledDrugs() {
  const { db, location } = practiceContext()
  const last = db
    .selectDistinctOn([controlledDrugEntry.productId], {
      productId: controlledDrugEntry.productId,
      balance: controlledDrugEntry.balanceAfter,
    })
    .from(controlledDrugEntry)
    .where(eq(controlledDrugEntry.locationId, location.id))
    .orderBy(controlledDrugEntry.productId, desc(controlledDrugEntry.entryNo))
    .as('last')
  const rows = await db
    .select({ product, balance: last.balance })
    .from(product)
    .leftJoin(last, eq(last.productId, product.id))
    .where(eq(product.isControlled, true))
  return rows.map(({ product: { id, nameAz, nameRu, nameEn, strength, stockUnit }, balance }) => ({
    id,
    names: { az: nameAz, ru: nameRu, en: nameEn },
    strength,
    unit: stockUnit,
    balance: balance ?? 0,
  }))
}

/**
 * A drug's entries of a period, its two days in the practice's time zone, with the balance before and after them;
 * undefined for a product that is not controlled. The period picks the first entry and the last, and every number
 * between them is there, so the balances add up whatever the clocks said.
 */
export async function drugRegister(productId: string, { from, to }: { from: string; to: string }) {
  const { db, location } = practiceContext()
  const [controlled] = await db
    .select({ id: product.id })
    .from(product)
    .where(and(eq(product.id, productId), eq(product.isControlled, true)))
  if (!controlled) return undefined

  const entry = controlledDrugEntry
  const here = and(eq(entry.productId, productId), eq(entry.locationId, location.id))
  const day = practiceDayOf(sql`${entry.occurredAt}`)
  const [ends] = await db
    .select({ first: min(entry.entryNo), last: max(entry.entryNo) })
    .from(entry)
    .where(and(here, gte(day, from), lte(day, to)))
  const first = ends?.first ?? null
  const last = ends?.last ?? null
  const rows =
    first === null || last === null
      ? []
      : await db
          .select({
            number: entry.entryNo,
            kind: entry.kind,
            occurredAt: entry.occurredAt,
            quantity: entry.quantityDelta,
            balanceAfter: entry.balanceAfter,
            batch: { number: lot.lotNumber, expiryOn: lot.expiryOn },
            receiptId: goodsReceipt.id,
            supplier: goodsReceipt.supplier,
            documentNumber: goodsReceipt.documentNumber,
            visitId: entry.encounterId,
            patientId: entry.patientId,
            administrationId: stockMovement.administrationId,
            signedBy: { id: staffMember.id, displayName: staffMember.displayName },
          })
          .from(entry)
          .innerJoin(lot, eq(lot.id, entry.lotId))
          .innerJoin(staffMember, eq(staffMember.id, entry.signedBy))
          .innerJoin(stockMovement, eq(stockMovement.id, entry.stockMovementId))
          .leftJoin(goodsReceiptLine, eq(goodsReceiptLine.id, stockMovement.goodsReceiptLineId))
          .leftJoin(goodsReceipt, eq(goodsReceipt.id, goodsReceiptLine.goodsReceiptId))
          .where(and(here, gte(entry.entryNo, first), lte(entry.entryNo, last)))
          .orderBy(asc(entry.entryNo))

  // The entry before the period's first; with none in the period, the last one before it.
  const [before] = await db
    .select({ balance: entry.balanceAfter })
    .from(entry)
    .where(and(here, first === null ? lt(day, from) : lt(entry.entryNo, first)))
    .orderBy(desc(entry.entryNo))
    .limit(1)
  const balanceBefore = before?.balance ?? 0
  return {
    balanceBefore,
    entries: rows.map(({ receiptId, supplier, documentNumber, ...row }) => ({
      ...row,
      delivery: receiptId === null ? null : { supplier, documentNumber },
    })),
    balanceAfter: rows.at(-1)?.balanceAfter ?? balanceBefore,
  }
}
