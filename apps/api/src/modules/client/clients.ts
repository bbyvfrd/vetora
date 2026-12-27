import { and, asc, eq, inArray, type SQL, type SQLWrapper, sql } from 'drizzle-orm'
import type { LangCode } from '../../platform/db/domains.js'
import { inParts } from '../../platform/db/parts.js'
import { holdsWord, wordsOf } from '../../platform/db/text.js'
import { practiceContext } from '../../platform/request-context.js'
import { client, clientContact } from './schema.js'

/**
 * The Client module's work for a request (spec #18, "Tables": the client module; #21): the clients a phone number
 * reaches, and a client registered with their phone. Everything runs in the request's transaction (practiceContext()),
 * as the actor. Names and numbers are personal data: nothing here logs them.
 */

/** The contact kinds that hold a phone number, stored in E.164. */
export const PHONE_KINDS = ['phone', 'whatsapp', 'telegram'] as const

export type ClientMatch = {
  id: string
  firstName: string | null
  lastName: string | null
  patronymic: string | null
  preferredLanguage: LangCode
}

/**
 * Every active client with a phone contact of this number (E.164), in the order they were registered: none, one, or
 * several, since a family often shares one phone (duplicates are warned about, never blocked).
 */
export async function findClientsByPhone(phone: string): Promise<ClientMatch[]> {
  const { db } = practiceContext()
  const holders = db
    .select({ id: clientContact.clientId })
    .from(clientContact)
    .where(and(eq(clientContact.valueNormalised, phone), inArray(clientContact.kind, [...PHONE_KINDS])))
  return db
    .select({
      id: client.id,
      firstName: client.firstName,
      lastName: client.lastName,
      patronymic: client.patronymic,
      preferredLanguage: client.preferredLanguage,
    })
    .from(client)
    .where(and(inArray(client.id, holders), eq(client.status, 'active')))
    .orderBy(asc(client.createdAt), asc(client.id))
}

/**
 * Hold a client until the transaction ends: whatever moves their money takes this first, so two such changes run one
 * after the other (billing's settlement.ts). A row lock, since request code takes no advisory locks (spec 0001,
 * "Connections"); new rows that name the client do not wait for it. False when there is no such client.
 */
export async function holdClient(id: string): Promise<boolean> {
  const { db } = practiceContext()
  const held = await db.select({ id: client.id }).from(client).where(eq(client.id, id)).for('no key update')
  return held.length > 0
}

/** Hold several clients at once, in the order of their ids, so two such changes never wait for each other. */
export async function holdClients(ids: readonly string[]): Promise<void> {
  const { db } = practiceContext()
  for (const part of inParts([...ids].sort())) {
    await db
      .select({ id: client.id })
      .from(client)
      .where(inArray(client.id, part))
      .orderBy(asc(client.id))
      .for('no key update')
  }
}

export type ClientInput = {
  id: string
  firstName: string
  lastName: string
  patronymic?: string | null
  preferredLanguage: LangCode
  /** As typed. */
  phone: string
  /** The same number in E.164 (the contracts' normalisePhone()). */
  phoneNormalised: string
}

/**
 * Register a person with their phone as the primary contact; the same id again changes nothing and answers
 * `existing`.
 */
export async function registerClient(input: ClientInput): Promise<'created' | 'existing'> {
  const { db } = practiceContext()
  const created = await db
    .insert(client)
    .values({
      id: input.id,
      kind: 'person',
      firstName: input.firstName,
      lastName: input.lastName,
      patronymic: input.patronymic || null,
      preferredLanguage: input.preferredLanguage,
    })
    .onConflictDoNothing({ target: client.id })
    .returning({ id: client.id })
  if (created.length === 0) return 'existing'
  await db.insert(clientContact).values({
    clientId: input.id,
    kind: 'phone',
    value: input.phone,
    valueNormalised: input.phoneNormalised,
    isPrimary: true,
  })
  return 'created'
}

/** Whether the client is on record exactly as they are asked for: a retry, and not a correction (docs/practice-routes.md). */
export async function isRegisteredAs(input: ClientInput): Promise<boolean> {
  const stored = await readClient(input.id)
  return (
    stored?.firstName === input.firstName &&
    stored.lastName === input.lastName &&
    stored.patronymic === (input.patronymic || null) &&
    stored.preferredLanguage === input.preferredLanguage &&
    stored.phone === input.phone
  )
}

/** A client's name, as the clinic writes it from its three parts. */
export type ClientName = { id: string; firstName: string | null; lastName: string | null; patronymic: string | null }

const NAME_COLUMNS = {
  id: client.id,
  firstName: client.firstName,
  lastName: client.lastName,
  patronymic: client.patronymic,
}

/** A client as a page names them (#22, #62): the name, and the primary phone as it was typed. */
export type ClientCard = ClientName & { phone: string | null }

/** The clients' cards by the condition, in the order given. */
async function cards(where: SQL | undefined, orderBy: SQLWrapper[] = [], limit?: number): Promise<ClientCard[]> {
  const { db } = practiceContext()
  const rows = db
    .select({ ...NAME_COLUMNS, phone: clientContact.value })
    .from(client)
    .leftJoin(clientContact, and(eq(clientContact.clientId, client.id), eq(clientContact.isPrimary, true)))
    .where(where)
    .orderBy(...orderBy.map((by) => by.getSQL()))
  return limit === undefined ? rows : rows.limit(limit)
}

/** What a patient header shows of its owner (#22). */
export async function clientCard(id: string): Promise<ClientCard | undefined> {
  const [card] = await cards(eq(client.id, id))
  return card
}

/** The clients' cards by id (#62: those who owe). */
export async function clientCards(ids: readonly string[]): Promise<Map<string, ClientCard>> {
  if (ids.length === 0) return new Map()
  return new Map((await cards(inArray(client.id, [...ids]))).map((card) => [card.id, card]))
}

/** A client's whole name, as one text to search. */
const wholeName = sql`concat_ws(' ', ${client.lastName}, ${client.firstName}, ${client.patronymic}, ${client.organisationName})`

/** The clients with a phone that holds the typed digits, however either was written; undefined when none was typed. */
function reachedAt(text: string): SQL | undefined {
  // A local number starts with a 0 that its stored form, +994 and the rest, does not have; "+994 (0)50" has both.
  const digits = text
    .replace(/^\s*(\+|00)\s*994\D*0/, '994')
    .replaceAll(/\D/g, '')
    .replace(/^0+/, '')
  if (digits === '') return undefined
  const { db } = practiceContext()
  const holders = db
    .select({ id: clientContact.clientId })
    .from(clientContact)
    .where(
      and(
        sql`position(${digits} in ${clientContact.valueNormalised}) > 0`,
        inArray(clientContact.kind, [...PHONE_KINDS]),
      ),
    )
  return inArray(client.id, holders)
}

/**
 * The active clients a typed text finds (#62), by name: with a letter in it, those whose name holds every word of it;
 * with digits alone, those with a phone that holds them, however either was written.
 */
export async function findClients(text: string, limit: number): Promise<ClientCard[]> {
  const byName = [client.lastName, client.firstName, client.patronymic, client.id]
  const active = eq(client.status, 'active')
  const words = wordsOf(text)
  if (words) return cards(and(active, ...words.map((word) => holdsWord(wholeName, word))), byName, limit)
  const reached = reachedAt(text)
  return reached ? cards(and(active, reached), byName, limit) : []
}

/** The active clients whose name holds the word (#84: whose animals a text finds). */
export async function clientsNamed(word: string): Promise<string[]> {
  const { db } = practiceContext()
  const rows = await db
    .select({ id: client.id })
    .from(client)
    .where(and(eq(client.status, 'active'), holdsWord(wholeName, word)))
  return rows.map(({ id }) => id)
}

/** The active clients a typed number reaches (#84). */
export async function clientsReachedAt(phone: string): Promise<string[]> {
  const reached = reachedAt(phone)
  if (!reached) return []
  const { db } = practiceContext()
  const rows = await db
    .select({ id: client.id })
    .from(client)
    .where(and(eq(client.status, 'active'), reached))
  return rows.map(({ id }) => id)
}

/** A client as their page shows and corrects them (#85); undefined when there is no such client. */
export async function readClient(id: string) {
  const { db } = practiceContext()
  const [row] = await db
    .select({
      ...NAME_COLUMNS,
      version: client.version,
      preferredLanguage: client.preferredLanguage,
      address: client.address,
    })
    .from(client)
    .where(eq(client.id, id))
  if (!row) return undefined
  return { ...row, phone: (await clientCard(id))?.phone ?? null }
}

/**
 * Correct a client's name, language and primary phone (#85), against the version the person read. The phone's row is
 * written only when the number is another, so that the audit says what changed.
 */
export async function changeClient(input: ClientInput & { version: number }): Promise<'changed' | 'stale' | 'missing'> {
  const { db } = practiceContext()
  const { id, version, phone, phoneNormalised, patronymic, ...name } = input
  const changed = await db
    .update(client)
    .set({ ...name, patronymic: patronymic || null })
    .where(and(eq(client.id, id), eq(client.version, version)))
    .returning({ id: client.id })
  if (changed.length === 0) return (await clientExists(id)) ? 'stale' : 'missing'
  const isPrimary = and(eq(clientContact.clientId, id), eq(clientContact.isPrimary, true))
  const [primary] = await db.select({ value: clientContact.value }).from(clientContact).where(isPrimary)
  if (!primary) {
    await db
      .insert(clientContact)
      .values({ clientId: id, kind: 'phone', value: phone, valueNormalised: phoneNormalised, isPrimary: true })
  } else if (primary.value !== phone) {
    await db.update(clientContact).set({ value: phone, valueNormalised: phoneNormalised }).where(isPrimary)
  }
  return 'changed'
}

/** The clients' names by id (#22: the rows of Visits today). */
export async function clientNames(ids: readonly string[]): Promise<Map<string, ClientName>> {
  if (ids.length === 0) return new Map()
  const { db } = practiceContext()
  const rows = await db
    .select(NAME_COLUMNS)
    .from(client)
    .where(inArray(client.id, [...ids]))
  return new Map(rows.map((row) => [row.id, row]))
}

/** Whether an active client has this id. */
export async function clientExists(id: string): Promise<boolean> {
  const { db } = practiceContext()
  const [row] = await db
    .select({ id: client.id })
    .from(client)
    .where(and(eq(client.id, id), eq(client.status, 'active')))
  return row !== undefined
}
