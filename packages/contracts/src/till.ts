import { z } from 'zod'
import { Currency, MinorUnits } from './invoices.js'
import { PAYMENT_MAX_MINOR, PaymentMethod } from './payments.js'
import { CalendarDay, PracticePath } from './practice.js'
import { ClientName, StaffName } from './visit-parts.js'

/**
 * The till (#64; spec #59, "`cash_day_close`"; stories 15 to 17; ADR 0012): what a location took on a day by method,
 * the cash counted against it, and the day closed, after which money counts in the next one.
 */

/** GET /api/p/{practiceId}/till query. */
export const TillQuery = z.object({
  /** The day, `YYYY-MM-DD` where the practice is; left out for today. */
  day: CalendarDay.optional(),
})
export type TillQuery = z.infer<typeof TillQuery>

/** GET /api/p/{practiceId}/till response. */
export const Till = z.object({
  /** The day shown, `YYYY-MM-DD` where the practice is. */
  day: z.iso.date(),
  /** Whether it has come: a day ahead is not closed. */
  closable: z.boolean(),
  currency: Currency,
  /** The day's payments less its refunds, by method. */
  totals: z.object({ cashMinor: MinorUnits, cardMinor: MinorUnits, transferMinor: MinorUnits }),
  /** The payments the day counts, the newest first. */
  payments: z.array(
    z.object({
      id: z.uuid(),
      occurredAt: z.iso.datetime(),
      /** Below zero for a refund. */
      amountMinor: MinorUnits,
      method: PaymentMethod,
      /** Null for a sale at the counter. */
      client: ClientName.nullable(),
      receivedBy: StaffName,
      /** The number of its fiscal receipt as it stands. */
      fiscalReceiptNumber: z.string().nullable(),
    }),
  ),
  /** How the day was closed; null while it is open. */
  close: z
    .object({
      id: z.uuid(),
      countedCashMinor: MinorUnits.nonnegative(),
      /** The cash counted less the day's; below zero when some is missing. */
      differenceMinor: MinorUnits,
      note: z.string().nullable(),
      closedBy: StaffName,
      closedAt: z.iso.datetime(),
    })
    .nullable(),
  /** The days before today that took money and are not closed, the oldest first. */
  openDays: z.array(z.iso.date()),
})
export type Till = z.infer<typeof Till>

/** The path of a day's close: its id, a UUID v7 the client generates. */
export const DayClosePath = PracticePath.extend({ closeId: z.uuidv7() })
export type DayClosePath = z.infer<typeof DayClosePath>

/** PUT /api/p/{practiceId}/till/closes/{closeId} request. */
export const NewDayClose = z.object({
  /** The day to close: today, or one before it. */
  day: CalendarDay,
  /** The day's cash as the person read it; a payment taken since answers 409. */
  expectedCashMinor: MinorUnits,
  /** The cash in the till, without what is kept there overnight. */
  countedCashMinor: MinorUnits.nonnegative().max(PAYMENT_MAX_MINOR),
  /** What explains a difference. */
  note: z.string().trim().min(1).max(500).nullable(),
})
export type NewDayClose = z.infer<typeof NewDayClose>
