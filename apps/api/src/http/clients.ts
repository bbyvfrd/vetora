import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  ChangeHeaders,
  ClientDetails,
  ClientPath,
  ClientRecord,
  normalisePhone,
  PracticeHeaders,
  versionOfTag,
  versionTag,
} from '@vetora/contracts'
import { changeClient, readClient } from '../modules/client/index.js'
import { listSpecies, patientsOwnedBy } from '../modules/patient/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'

/** A client as they are registered, with their animals, and what is corrected of them (spec #83, stories 6 and 9; #85). */

export const clientRecordRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/clients/{clientId}',
  middleware: [practiceRoute('readRecords')],
  summary: 'A client',
  description:
    'The name, phone and language, and the animals they own today, dead or alive. The version for If-Match is in the ETag.',
  request: { params: ClientPath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The client', content: { 'application/json': { schema: ClientRecord } } },
    404: { description: 'No such client (problem details)' },
    ...refusals,
  },
})

/** The client as they now stand; undefined when there is none. */
async function clientBody(id: string): Promise<ClientRecord | undefined> {
  const found = await readClient(id)
  if (!found) return undefined
  // Nothing on screen writes an address yet; the documents print it (ADR 0018).
  const { address: _, ...client } = found
  const [owned, species] = await Promise.all([patientsOwnedBy([id], { deadToo: true }), listSpecies()])
  const names = new Map(species.map((item) => [item.id, item.name]))
  return {
    ...client,
    patients: (owned.get(id) ?? []).flatMap((row) => {
      const name = names.get(row.speciesId)
      return name ? [{ ...row, species: name }] : []
    }),
  }
}

export const getClientRecord: RouteHandler<typeof clientRecordRoute, Env> = async (c) => {
  const client = await clientBody(c.req.valid('param').clientId)
  if (!client) return problem(c, 404, 'No such client')
  c.header('etag', versionTag(client.version))
  return c.json(client, 200)
}

export const clientDetailsRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/clients/{clientId}/details',
  middleware: [practiceRoute('registerClientsAndPatients')],
  summary: "Correct a client's details",
  description: 'Writes the name, the primary phone and the language, against the version in If-Match.',
  request: {
    params: ClientPath,
    headers: ChangeHeaders,
    body: { content: { 'application/json': { schema: ClientDetails } }, required: true },
  },
  responses: {
    200: { description: 'The client as they now stand', content: { 'application/json': { schema: ClientRecord } } },
    404: { description: 'No such client (problem details)' },
    412: { description: 'The client changed since they were read (problem details)' },
    ...refusals,
  },
})

export const putClientDetails: RouteHandler<typeof clientDetailsRoute, Env> = async (c) => {
  const { clientId: id } = c.req.valid('param')
  const details = c.req.valid('json')
  const version = versionOfTag(c.req.valid('header')['if-match'])
  // Validated by the schema, which reads it with the same function.
  const phoneNormalised = normalisePhone(details.phone) as string
  switch (await changeClient({ id, version, ...details, phoneNormalised })) {
    case 'missing':
      return problem(c, 404, 'No such client')
    case 'stale':
      return problem(c, 412, 'The client changed since they were read')
    case 'changed': {
      const client = await clientBody(id)
      if (!client) throw new Error('a changed client is not there')
      c.header('etag', versionTag(client.version))
      return c.json(client, 200)
    }
  }
}
