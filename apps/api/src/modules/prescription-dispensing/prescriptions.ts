import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { calculateDose } from '../../platform/db/domains.js'
import { staffMember } from '../../platform/db/platform-tables.js'
import { practiceContext } from '../../platform/request-context.js'
import { drugForLine, productsById } from '../inventory/index.js'
import { dispensedOf } from './dispenses.js'
import { doseCalculation, type PRESCRIPTION_STATUSES, prescription, prescriptionLine } from './schema.js'

/**
 * A visit's prescriptions (spec #41, "Prescription behaviour"; stories 26 to 40; #43): the draft created with its
 * first line, lines added, changed and removed while it is a draft, Issue prescription under the care relationship
 * the route took from the Clinical Record module, and Cancel prescription with a reason. Everything runs in the
 * request's transaction (practiceContext()), as the actor. The database holds the rules whatever this code does: the
 * issue trigger (RX-2, AC-14, at least one line), the freeze of an issued prescription and its lines
 * (vetora.frozen_record), and the visit's one draft, each surfacing as the request's 409.
 *
 * A line saved with the calculator (#44) keeps how its dose was worked out: the caller names the weight and the species
 * from the Clinical Record and Patient modules, the vet the dose per kg, and the result is worked out here from the
 * product's own concentration (RX-5). A calculation is never changed; the newest of a line is the one read.
 */

type LineRow = typeof prescriptionLine.$inferSelect
type CalculationRow = typeof doseCalculation.$inferSelect

/** What a dose is worked out from but the concentration: the weight and species the caller read, the vet's dose per kg. */
export type DoseWorking = {
  weight: { observationId: string; kg: number }
  speciesId: string
  perKg: number
  unit: CalculationRow['doseUnit']
  /** The result the vet was shown. */
  shown: number
}

/** A line's directions, its quantity and who supplies it. */
export type LineInput = {
  dose: number
  route: NonNullable<LineRow['route']>
  frequency: NonNullable<LineRow['frequency']>
  days: number | null
  quantity: number
  note: string
  suppliedByClinic: boolean
  /** Left out when the dose was typed without the calculator, or changed after it. */
  calculation?: DoseWorking
}

/** A line to write: its id, made by the client, its medication and its directions. */
export type NewLine = LineInput & { id: string; productId: string }

/** A prescription as the card shows it: its live lines, each with its product's names. */
export type PrescriptionView = {
  id: string
  visitId: string
  status: (typeof PRESCRIPTION_STATUSES)[number]
  version: number
  prescriber: { id: string; displayName: string }
  issuedAt: Date | null
  cancelledAt: Date | null
  cancelReason: string | null
  lines: {
    id: string
    productId: string
    names: { az: string | null; ru: string | null; en: string | null }
    strength: string | null
    unit: LineRow['doseUnit']
    dose: number | null
    route: LineRow['route']
    frequency: LineRow['frequency']
    days: number | null
    quantity: number
    /** How much of the quantity was dispensed so far (#45). */
    dispensed: number
    note: string
    suppliedByClinic: boolean
    /** The newest calculation; null for a dose typed without one. */
    calculation: {
      weightKg: number
      perKg: number
      unit: CalculationRow['doseUnit']
      concentration: { amount: number; unit: CalculationRow['concentrationUnit'] }
      amount: number
    } | null
  }[]
}

/** How a change against a version ended: the prescription as it now stands, a stale version, or no such prescription. */
export type PrescriptionChange =
  | { status: 'changed'; prescription: PrescriptionView }
  | { status: 'stale' }
  | { status: 'missing' }

/** The dose cannot be worked out: the product has no concentration, or its unit and the dose's do not match. */
type NoDose =
  | { status: 'no-dose' }
  /** The dose comes out other than the vet was shown: the weight or the concentration changed meanwhile. */
  | { status: 'dose-moved' }

export type LineOutcome =
  | PrescriptionChange
  | NoDose
  /** The line is already on this prescription (a retry): the prescription as it stands. */
  | { status: 'existing'; prescription: PrescriptionView }
  /** The line id names another prescription's line, or one of this prescription's written otherwise. */
  | { status: 'taken' }
  /** No such drug among the products, or one no longer active. */
  | { status: 'no-product' }

export type CreateOutcome =
  | NoDose
  | { status: 'created' | 'existing'; prescription: PrescriptionView }
  /** The prescription id names another visit's prescription, or the line id a line written otherwise or elsewhere. */
  | { status: 'taken' }
  /** The visit already has a draft under another id. */
  | { status: 'visit-has-draft' }
  | { status: 'no-product' }

export type CancelOutcome =
  | PrescriptionChange
  /** A draft: there is nothing to withdraw yet. */
  | { status: 'not-issued' }

/** The calculation in force of each line that has one: its newest (RX-5). */
async function calculationsInForce(lineIds: string[]): Promise<Map<string, CalculationRow>> {
  if (lineIds.length === 0) return new Map()
  const { db } = practiceContext()
  const rows = await db
    .selectDistinctOn([doseCalculation.prescriptionLineId])
    .from(doseCalculation)
    .where(inArray(doseCalculation.prescriptionLineId, lineIds))
    .orderBy(doseCalculation.prescriptionLineId, desc(doseCalculation.id))
  return new Map(rows.map((row) => [row.prescriptionLineId, row]))
}

const calculationOf = (row: CalculationRow | undefined) =>
  row
    ? {
        weightKg: row.weightKg,
        perKg: row.dosePerKg,
        unit: row.doseUnit,
        concentration: { amount: row.concentration, unit: row.concentrationUnit },
        amount: row.resultAmount,
      }
    : null

/** The prescriptions `where` names with their live lines, oldest first. */
async function read(where: ReturnType<typeof eq>): Promise<PrescriptionView[]> {
  const { db } = practiceContext()
  const rows = await db
    .select({ row: prescription, prescriberName: staffMember.displayName })
    .from(prescription)
    .innerJoin(staffMember, eq(staffMember.id, prescription.prescriberId))
    .where(where)
    .orderBy(asc(prescription.createdAt), asc(prescription.id))
  if (rows.length === 0) return []
  const ids = rows.map(({ row }) => row.id)
  const lines = await db
    .select()
    .from(prescriptionLine)
    .where(and(inArray(prescriptionLine.prescriptionId, ids), isNull(prescriptionLine.removedAt)))
    .orderBy(asc(prescriptionLine.sort), asc(prescriptionLine.id))
  const products = await productsById(lines.map((line) => line.productId))
  const calculations = await calculationsInForce(lines.map((line) => line.id))
  const dispensed = await dispensedOf(lines.map((line) => line.id))
  return rows.map(({ row, prescriberName }) => ({
    id: row.id,
    visitId: row.encounterId,
    status: row.status,
    version: row.version,
    prescriber: { id: row.prescriberId, displayName: prescriberName },
    issuedAt: row.issuedAt,
    cancelledAt: row.cancelledAt,
    cancelReason: row.cancelReason,
    lines: lines
      .filter((line) => line.prescriptionId === row.id)
      .map((line) => {
        const product = products.get(line.productId)
        // The key holds the product, which is never deleted (IN-6).
        if (!product) throw new Error('a prescription line names a product that is not there')
        return {
          id: line.id,
          productId: line.productId,
          names: product.names,
          strength: product.strength,
          unit: line.doseUnit,
          dose: line.doseAmount,
          route: line.route,
          frequency: line.frequency,
          days: line.durationDays,
          quantity: line.quantity,
          dispensed: dispensed.get(line.id) ?? 0,
          note: line.instructions ?? '',
          suppliedByClinic: line.dispenseAtClinic,
          calculation: calculationOf(calculations.get(line.id)),
        }
      }),
  }))
}

/** The prescription just written; the key holds it, so its absence is a fault. */
async function readBack(id: string): Promise<PrescriptionView> {
  const [view] = await read(eq(prescription.id, id))
  if (!view) throw new Error('a prescription just written is not there')
  return view
}

/** A draft cancelled with its visit was never issued: it is left out of what is read, as a discarded invoice is. */
const isReadable = or(eq(prescription.status, 'draft'), isNotNull(prescription.issuedAt))

/** The prescription as it stands; undefined when there is none, or it was cancelled as a draft. */
export async function readPrescription(id: string): Promise<PrescriptionView | undefined> {
  const [view] = await read(sql`${prescription.id} = ${id} and ${isReadable}`)
  return view
}

/** The visit's prescriptions, oldest first: its draft, the issued ones, and the ones issued and then cancelled. */
export async function visitPrescriptions(visitId: string): Promise<PrescriptionView[]> {
  return read(sql`${prescription.encounterId} = ${visitId} and ${isReadable}`)
}

/** Which visit a prescription is on; undefined when there is none, or it was cancelled as a draft. */
export async function visitOfPrescription(id: string): Promise<string | undefined> {
  const { db } = practiceContext()
  const [row] = await db
    .select({ visitId: prescription.encounterId })
    .from(prescription)
    .where(and(eq(prescription.id, id), isReadable))
  return row?.visitId
}

/** A line's columns from its directions; a blank note is no note. */
const columnsOf = (line: LineInput) => ({
  doseAmount: line.dose,
  route: line.route,
  frequency: line.frequency,
  // Given once, it has no duration.
  durationDays: line.frequency === 'once' ? null : line.days,
  quantity: line.quantity,
  instructions: line.note.trim() === '' ? null : line.note,
  dispenseAtClinic: line.suppliedByClinic,
})

type Drug = NonNullable<Awaited<ReturnType<typeof drugForLine>>>

/** The calculation of a line's dose, from the drug as it is now; undefined when it cannot be worked out. */
function workedOut(lineId: string, drug: Drug, { weight, speciesId, perKg, unit }: DoseWorking, actorId: string) {
  const { concentration, stockUnit } = drug
  const result =
    concentration &&
    calculateDose({
      weightKg: weight.kg,
      dosePerKg: perKg,
      doseUnit: unit,
      concentration: concentration.amount,
      concentrationUnit: concentration.unit,
      stockUnit,
    })
  if (!concentration || !result) return undefined
  return {
    prescriptionLineId: lineId,
    weightObservationId: weight.observationId,
    weightKg: weight.kg,
    speciesId,
    concentration: concentration.amount,
    concentrationUnit: concentration.unit,
    dosePerKg: perKg,
    doseUnit: unit,
    resultAmount: result.amount,
    resultUnit: stockUnit,
    calculatedBy: actorId,
  }
}

/**
 * Keep how a line's dose was worked out, when it was. Refused when it cannot be, and when it comes out other than the
 * vet was shown: a weight or a concentration has changed since.
 */
async function saveCalculation(
  lineId: string,
  drug: Drug,
  working: DoseWorking | undefined,
): Promise<NoDose | undefined> {
  if (!working) return undefined
  const { db, actor } = practiceContext()
  const calculation = workedOut(lineId, drug, working, actor.id)
  if (!calculation) return { status: 'no-dose' }
  if (calculation.resultAmount !== working.shown) return { status: 'dose-moved' }
  await db.insert(doseCalculation).values(calculation)
  return undefined
}

/**
 * Write a line after the prescription's others, counted in the product's stock unit as it is now, with its
 * calculation; undefined once it is written. Taken when the id is already a line (of this prescription or another).
 */
async function insertLine(
  prescriptionId: string,
  line: NewLine,
  drug: Drug,
): Promise<{ status: 'taken' } | NoDose | undefined> {
  const { db } = practiceContext()
  const inserted = await db
    .insert(prescriptionLine)
    .values({
      id: line.id,
      prescriptionId,
      productId: line.productId,
      doseUnit: drug.stockUnit,
      ...columnsOf(line),
      sort: sql`(select coalesce(max(${prescriptionLine.sort}), 0) + 1 from ${prescriptionLine} where ${prescriptionLine.prescriptionId} = ${prescriptionId})`,
    })
    .onConflictDoNothing({ target: prescriptionLine.id })
    .returning({ id: prescriptionLine.id })
  if (inserted.length === 0) return { status: 'taken' }
  return saveCalculation(line.id, drug, line.calculation)
}

/**
 * The prescription holding a line's id, when it is stored already: `same` when its medication, its directions and the
 * dose per kg it was worked out from are the ones asked for. A retry is answered as stored only then, so a line
 * corrected after a lost answer is never taken for saved.
 */
async function storedLine(line: NewLine): Promise<{ prescriptionId: string; same: boolean } | undefined> {
  const { db } = practiceContext()
  const [stored] = await db.select().from(prescriptionLine).where(eq(prescriptionLine.id, line.id))
  if (!stored) return undefined
  const asked = { productId: line.productId, ...columnsOf(line) }
  const same = (Object.keys(asked) as (keyof typeof asked)[]).every((column) => stored[column] === asked[column])
  const calculation = (await calculationsInForce([line.id])).get(line.id)
  const sameDose =
    calculation?.dosePerKg === line.calculation?.perKg && calculation?.doseUnit === line.calculation?.unit
  return { prescriptionId: stored.prescriptionId, same: same && sameDose }
}

/** The prescription a create's id already names: a retry's when it is this visit's with the same line, else taken. */
async function storedCreate(id: string, visitId: string, line: NewLine): Promise<CreateOutcome | undefined> {
  const { db } = practiceContext()
  const [stored] = await db
    .select({ visitId: prescription.encounterId })
    .from(prescription)
    .where(eq(prescription.id, id))
  if (!stored) return undefined
  const first = await storedLine(line)
  return stored.visitId === visitId && first?.prescriptionId === id && first.same
    ? { status: 'existing', prescription: await readBack(id) }
    : { status: 'taken' }
}

/**
 * Create a visit's draft prescription with its first line, started by the actor. The same request again changes nothing
 * and answers the prescription as it stands.
 */
export async function createPrescription(input: {
  id: string
  visitId: string
  patientId: string
  line: NewLine
}): Promise<CreateOutcome> {
  const { db, actor } = practiceContext()
  const stored = await storedCreate(input.id, input.visitId, input.line)
  if (stored) return stored
  const drug = await drugForLine(input.line.productId)
  if (!drug) return { status: 'no-product' }
  // No target: the id, or the visit's one draft (made beside this one by another tab), refuses it.
  const created = await db
    .insert(prescription)
    .values({ id: input.id, encounterId: input.visitId, patientId: input.patientId, prescriberId: actor.id })
    .onConflictDoNothing()
    .returning({ id: prescription.id })
  if (created.length === 0)
    return (await storedCreate(input.id, input.visitId, input.line)) ?? { status: 'visit-has-draft' }
  const refused = await insertLine(input.id, input.line, drug)
  if (refused) return refused
  return { status: 'created', prescription: await readBack(input.id) }
}

/**
 * Lock a prescription for a change against the version the person read (lock_parent()'s rule: the parent first, then
 * its lines): undefined when it may go ahead, else why not. An issued or a cancelled one goes ahead, and the
 * database's freeze then refuses the change; a draft cancelled with its visit reads as gone.
 */
async function lockForChange(id: string, version: number): Promise<PrescriptionChange | undefined> {
  const { db } = practiceContext()
  const [row] = await db
    .select({ version: prescription.version })
    .from(prescription)
    .where(and(eq(prescription.id, id), isReadable))
    .for('update')
  if (!row) return { status: 'missing' }
  if (row.version !== version) return { status: 'stale' }
  return undefined
}

/** A change to the lines moves the prescription's version on, so the next change is made against what it changed. */
async function bumpVersion(id: string): Promise<PrescriptionChange> {
  const { db } = practiceContext()
  await db.update(prescription).set({ updatedAt: sql`now()` }).where(eq(prescription.id, id))
  return { status: 'changed', prescription: await readBack(id) }
}

/**
 * Add a medication to a draft prescription against its version. The same line again on this prescription changes
 * nothing, whatever the version, and answers the prescription as it stands.
 */
export async function addLine(prescriptionId: string, version: number, line: NewLine): Promise<LineOutcome> {
  const stored = await storedLine(line)
  if (stored) {
    return stored.prescriptionId === prescriptionId && stored.same
      ? { status: 'existing', prescription: await readBack(prescriptionId) }
      : { status: 'taken' }
  }
  const refused = await lockForChange(prescriptionId, version)
  if (refused) return refused
  const drug = await drugForLine(line.productId)
  if (!drug) return { status: 'no-product' }
  return (await insertLine(prescriptionId, line, drug)) ?? bumpVersion(prescriptionId)
}

/** Update one live line of a draft prescription against its version; `missing` also when it is no live line of it. */
async function updateLine(
  prescriptionId: string,
  version: number,
  lineId: string,
  values: Partial<typeof prescriptionLine.$inferInsert> | { removedAt: ReturnType<typeof sql> },
): Promise<PrescriptionChange> {
  const { db } = practiceContext()
  const refused = await lockForChange(prescriptionId, version)
  if (refused) return refused
  const changed = await db
    .update(prescriptionLine)
    .set(values)
    .where(
      and(
        eq(prescriptionLine.id, lineId),
        eq(prescriptionLine.prescriptionId, prescriptionId),
        isNull(prescriptionLine.removedAt),
      ),
    )
    .returning({ id: prescriptionLine.id })
  return changed.length === 0 ? { status: 'missing' } : bumpVersion(prescriptionId)
}

/**
 * Change a draft line's directions, quantity and supply (story 32); its medication stays: another one is another line.
 * Worked out again, its dose has a new calculation beside the ones before; otherwise it keeps the one it has, whatever
 * dose is stored (story 22).
 */
export async function changeLine(
  prescriptionId: string,
  version: number,
  lineId: string,
  line: LineInput,
): Promise<LineOutcome> {
  const changed = await updateLine(prescriptionId, version, lineId, columnsOf(line))
  const stored = changed.status === 'changed' && changed.prescription.lines.find((item) => item.id === lineId)
  if (!stored || !line.calculation) return changed
  const drug = await drugForLine(stored.productId)
  if (!drug) return { status: 'no-product' }
  // The product is counted otherwise since the line was written: a dose worked out now would be in another unit.
  if (drug.stockUnit !== stored.unit) return { status: 'no-dose' }
  const refused = await saveCalculation(lineId, drug, line.calculation)
  return refused ?? { status: 'changed', prescription: await readBack(prescriptionId) }
}

/** Remove a line from a draft prescription (story 32); it stays in the table, left out of what is read (ADR 0010). */
export const removeLine = (prescriptionId: string, version: number, lineId: string) =>
  updateLine(prescriptionId, version, lineId, { removedAt: sql`now()` })

/**
 * Issue a prescription (stories 33 to 35) against its version: the actor becomes its prescriber, under the care
 * relationship the caller renewed in this transaction, and the issue trigger checks both (RX-2, AC-14) and that it has
 * a line. A second issue is the freeze's refusal.
 */
export async function issuePrescription(
  id: string,
  version: number,
  careRelationshipId: string,
): Promise<PrescriptionChange> {
  const { db, actor } = practiceContext()
  const refused = await lockForChange(id, version)
  if (refused) return refused
  await db
    .update(prescription)
    .set({ status: 'issued', issuedAt: sql`now()`, prescriberId: actor.id, careRelationshipId })
    .where(eq(prescription.id, id))
  return { status: 'changed', prescription: await readBack(id) }
}

/** Cancel an issued prescription with a reason (story 36) against its version; a second cancel is the freeze's refusal. */
export async function cancelPrescription(id: string, version: number, reason: string): Promise<CancelOutcome> {
  const { db } = practiceContext()
  const refused = await lockForChange(id, version)
  if (refused) return refused
  const [cancelled] = await db
    .update(prescription)
    .set({ status: 'cancelled', cancelledAt: sql`now()`, cancelReason: reason })
    .where(and(eq(prescription.id, id), isNotNull(prescription.issuedAt)))
    .returning({ id: prescription.id })
  return cancelled ? { status: 'changed', prescription: await readBack(id) } : { status: 'not-issued' }
}

/** Cancel visit's request (story 71): the visit's draft prescription, if any, goes with it; an issued one is left as it is. */
export async function cancelDraftPrescription(visitId: string): Promise<void> {
  const { db } = practiceContext()
  await db
    .update(prescription)
    .set({ status: 'cancelled', cancelledAt: sql`now()` })
    .where(and(eq(prescription.encounterId, visitId), eq(prescription.status, 'draft')))
}
