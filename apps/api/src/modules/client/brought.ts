import { asc, eq, inArray } from 'drizzle-orm'
import type { LangCode } from '../../platform/db/domains.js'
import { inParts } from '../../platform/db/parts.js'
import { practiceContext } from '../../platform/request-context.js'
import { PHONE_KINDS } from './clients.js'
import { client, clientContact } from './schema.js'

/** The clients of a clinic's own list (spec #108, ADR 0021): whom it may name already, and those it brings in. */

/** Every client in use by name and phones (E.164), for a list's people to be found among, in the order they came. */
export async function clientsToMatch(): Promise<
  { id: string; lastName: string | null; firstName: string | null; patronymic: string | null; phones: string[] }[]
> {
  const { db } = practiceContext()
  const clients = await db
    .select({ id: client.id, lastName: client.lastName, firstName: client.firstName, patronymic: client.patronymic })
    .from(client)
    .where(eq(client.status, 'active'))
    .orderBy(asc(client.createdAt), asc(client.id))
  const phones = new Map<string, string[]>()
  const contacts = await db
    .select({ clientId: clientContact.clientId, phone: clientContact.valueNormalised })
    .from(clientContact)
    .where(inArray(clientContact.kind, [...PHONE_KINDS]))
  for (const { clientId, phone } of contacts) phones.set(clientId, [...(phones.get(clientId) ?? []), phone])
  return clients.map((row) => ({ ...row, phones: phones.get(row.id) ?? [] }))
}

/** A client a list names, their phone as it was written and in E.164. */
export type BroughtClient = {
  id: string
  lastName: string
  firstName: string | null
  patronymic: string | null
  preferredLanguage: LangCode
  phone: { written: string; normalised: string } | null
}

/** Write the clients an import brings in, each with their phone when the list has one. */
export async function bringClients(importBatchId: string, clients: readonly BroughtClient[]): Promise<void> {
  const { db } = practiceContext()
  for (const part of inParts(clients)) {
    await db
      .insert(client)
      .values(part.map(({ phone: _, ...person }) => ({ ...person, kind: 'person' as const, importBatchId })))
    const contacts = part.flatMap(({ id, phone }) =>
      phone
        ? [
            {
              clientId: id,
              kind: 'phone' as const,
              value: phone.written,
              valueNormalised: phone.normalised,
              isPrimary: true,
              importBatchId,
            },
          ]
        : [],
    )
    if (contacts.length > 0) await db.insert(clientContact).values(contacts)
  }
}
