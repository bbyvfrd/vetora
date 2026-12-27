import { z } from 'zod'
import { HANDLE } from '../../platform/auth/names.js'
import { type CommandSession, withCommandSession } from '../../platform/db/command-session.js'
import { CURRENCY_CODES } from '../../platform/db/domains.js'
import { runInCommand } from '../../platform/db/run.js'
import { uuidv7 } from '../../platform/ids.js'
import { activeStaffMember } from '../identity-access/index.js'
import { type BatchProblem, type DeliveryLine, type DeliveryRefusal, writeDelivery } from './delivery.js'
import { activeSchema, allOrNothing, loadInput, Refused } from './entries.js'

/**
 * Receiving stock (spec #41, "Commands": receive-stock; stories 8 to 12; #42): one supplier's delivery from a file,
 * for a clinic's first stock beside the receiving screen (receive.ts, #70). The rows name the staff member who received it as their actor (IN-1), and their
 * audit the command beside them (`migration:receive-stock`).
 */

/** Text on a delivery document. */
const DocumentText = z.string().trim().min(1).max(200)

/** What the delivery brought of one batch. */
const deliveryLine = z.strictObject({
  /** A name of the product, in any language. */
  product: DocumentText,
  lotNumber: DocumentText,
  expiryOn: z.iso.date(),
  /** In the product's stock unit. */
  quantity: z.number().positive(),
  /** What the whole line cost, in minor units (IN-4); null, said outright, when it is not known. */
  costTotalMinor: z.int().nonnegative().nullable(),
  currency: z.enum(CURRENCY_CODES),
})

/** The file `receive-stock` reads: one delivery. */
export const deliveryFile = z.strictObject({
  documentNumber: DocumentText,
  supplier: DocumentText,
  /** The branch and the place in it the delivery went to, by name; needed only as far as the practice has several. */
  location: DocumentText.optional(),
  stockLocation: DocumentText.optional(),
  lines: z.array(deliveryLine).min(1),
})

type DeliveryFile = z.output<typeof deliveryFile>

/** The arguments of a receipt, validated. */
export const receiveInput = loadInput.extend({
  /** The handle of the staff member who received the delivery. */
  receivedBy: z.string().regex(HANDLE, 'the username of the staff member who received it'),
})

/** Why a line is refused: its batch is, or no active product has its name, or two do. */
type LineProblem = BatchProblem | 'unknown-product'

type ReceiptOutcome =
  | { status: 'received'; receiptId: string; lines: number }
  /** Everything below wrote nothing. The practice code names no active practice. */
  | { status: 'no-practice' }
  /** The handle names no active staff member of the practice. */
  | { status: 'no-staff-member' }
  /** The names given, or their absence, leave no stock location or several. */
  | { status: 'no-stock-location'; found: number }
  | DeliveryRefusal
  /** Line `line` (counted from 0) is refused. */
  | { status: 'line-refused'; line: number; problem: LineProblem }

/** Take one delivery in, all of it in one transaction or none (writeDelivery()). */
export async function receiveStock(options: {
  migratorUrl: string
  practiceCode: string
  receivedBy: string
  delivery: DeliveryFile
}): Promise<ReceiptOutcome> {
  const { delivery, practiceCode } = options
  return withCommandSession({ url: options.migratorUrl, command: 'receive-stock' }, async (session) => {
    const schema = await activeSchema(session, practiceCode)
    if (!schema) return { status: 'no-practice' }
    const staffId = await activeStaffMember(session, schema, { practiceCode, handle: options.receivedBy })
    if (!staffId) return { status: 'no-staff-member' }
    return allOrNothing<ReceiptOutcome>(session, async () => {
      await session.query(`select set_config('app.actor_id', $1, true)`, [staffId])
      const place = await stockLocationOf(session, schema, delivery)
      const receiptId = uuidv7()
      const lines: DeliveryLine[] = []
      for (const [index, { product, costTotalMinor, ...line }] of delivery.lines.entries()) {
        const productId = await productNamed(session, schema, product)
        if (!productId) {
          throw new Refused<ReceiptOutcome>({ status: 'line-refused', line: index, problem: 'unknown-product' })
        }
        lines.push({ ...line, productId, costTotalMinor: costTotalMinor === null ? null : BigInt(costTotalMinor) })
      }
      const { supplier, documentNumber } = delivery
      await writeDelivery(await runInCommand(session, schema), {
        id: receiptId,
        place,
        supplier,
        documentNumber,
        receivedBy: staffId,
        lines,
      })
      return { status: 'received', receiptId, lines: delivery.lines.length }
    })
  })
}

/** The one active stock location the delivery names, its names left out while there is only one to mean. */
async function stockLocationOf(
  session: CommandSession,
  schema: string,
  { location, stockLocation }: DeliveryFile,
): Promise<{ id: string; locationId: string }> {
  const found = await session.query<{ id: string; location_id: string }>(
    `select s.id, s.location_id from ${schema}.stock_location s join ${schema}.location l on l.id = s.location_id
     where s.active and l.active
       and ($1::text is null or lower(l.name) = lower($1)) and ($2::text is null or lower(s.name) = lower($2))`,
    [location ?? null, stockLocation ?? null],
  )
  const [place] = found.rows
  if (!place || found.rows.length > 1) {
    throw new Refused<ReceiptOutcome>({ status: 'no-stock-location', found: found.rows.length })
  }
  return { id: place.id, locationId: place.location_id }
}

/** The active product with this name in any language, letter case aside; undefined for none, or for two. */
async function productNamed(session: CommandSession, schema: string, name: string): Promise<string | undefined> {
  const found = await session.query<{ id: string }>(
    `select id from ${schema}.product
     where active and lower($1) in (lower(name_az), lower(name_ru), lower(name_en))`,
    [name],
  )
  return found.rows.length === 1 ? found.rows[0]?.id : undefined
}
