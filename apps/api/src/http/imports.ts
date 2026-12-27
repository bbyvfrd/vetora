import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  ClientImport,
  ClientList,
  ClientListPreview,
  DebtImport,
  DebtList,
  DebtListPreview,
  IMPORT_MAX_BYTES,
  ImportPath,
  Imports,
  NewImportPath,
  PracticeHeaders,
  PracticePath,
} from '@vetora/contracts'
import type { Context, MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { bringOpeningDebts, withoutOpeningDebts } from '../modules/billing/index.js'
import { bringClients } from '../modules/client/index.js'
import { bringPatients } from '../modules/patient/index.js'
import { violatedKeyOf } from '../platform/db/errors.js'
import {
  closeImports,
  holdImports,
  importedUnder,
  importsMade,
  recordImport,
  revertImport,
} from '../platform/imports.js'
import { problem } from '../platform/problem.js'
import { planClientList } from './client-list.js'
import { planDebtList } from './debt-list.js'
import type { Env } from './env.js'
import { admit, locationRefused, practiceRoute, refusals } from './practice-context.js'

/**
 * A clinic's own lists brought in by its manager (spec #108; ADR 0021; #109 to #111): previewed, which writes nothing,
 * then brought in by the preview's key, taken back whole, until the import is closed. Names and phones travel in
 * bodies, and are never logged.
 */

const answer = <Schema>(description: string, schema: Schema) => ({
  description,
  content: { 'application/json': { schema } },
})
const body = <Schema>(schema: Schema) => ({ content: { 'application/json': { schema } }, required: true as const })

const limited = bodyLimit({ maxSize: IMPORT_MAX_BYTES, onError: (c) => problem(c, 413, 'The list is too long') })

/**
 * The list received before the practice's transaction opens, as a file is (files.ts): only from someone who may bring
 * one in, and no longer than they may be. Hono keeps the text it read, so the validation does not read it again.
 */
const receiveList: MiddlewareHandler<Env> = async (c, next) => {
  const admitted = await admit(c, 'importRecords', () => locationRefused(c))
  if (admitted instanceof Response) return admitted
  return limited(c, async () => {
    await c.req.text()
    await next()
  })
}
const middleware = practiceRoute('importRecords')
const listMiddleware = [receiveList, middleware]
const tooLong = { description: 'The list is too long (problem details)' }
const importsNow = answer('Every import, the latest first', Imports)
const refusedImport = {
  description:
    'The clinic or the list changed since the preview (`changed`), the id is another import, or the import is closed (`vetora.import_closed`) (problem details)',
}

export const importsRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/imports',
  middleware,
  summary: "The clinic's own lists brought in",
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: { 200: importsNow, ...refusals },
})

export const previewClientsRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/imports/clients/preview',
  middleware: listMiddleware,
  summary: 'What a list of clients and animals would do',
  description: 'Row by row; nothing is written.',
  request: { params: PracticePath, headers: PracticeHeaders, body: body(ClientList) },
  responses: { 200: answer('What would become of each row', ClientListPreview), ...refusals, 413: tooLong },
})

export const previewDebtsRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/imports/debts/preview',
  middleware: listMiddleware,
  summary: 'What a list of debts would do',
  description: 'Row by row; nothing is written.',
  request: { params: PracticePath, headers: PracticeHeaders, body: body(DebtList) },
  responses: { 200: answer('What would become of each row', DebtListPreview), ...refusals, 413: tooLong },
})

export const importClientsRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/imports/{importId}/clients',
  middleware: listMiddleware,
  summary: 'Bring in clients and their animals',
  description: 'The rows as they were previewed, all of them at once. The same import again changes nothing.',
  request: { params: NewImportPath, headers: PracticeHeaders, body: body(ClientImport) },
  responses: { 200: importsNow, ...refusals, 409: refusedImport, 413: tooLong },
})

export const importDebtsRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/imports/{importId}/debts',
  middleware: listMiddleware,
  summary: "Bring in clients' old debts",
  description:
    'The rows as they were previewed, all of them at once, when they come to the total of the clinic’s own books. The same import again changes nothing.',
  request: { params: NewImportPath, headers: PracticeHeaders, body: body(DebtImport) },
  responses: {
    200: importsNow,
    ...refusals,
    409: { description: `The list comes to another total (\`other_total\`). ${refusedImport.description}` },
    413: tooLong,
  },
})

export const revertImportRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/imports/{importId}/revert',
  middleware,
  summary: 'Take an import back',
  description: 'Everything it brought in is deleted, and nothing else.',
  request: { params: ImportPath, headers: PracticeHeaders },
  responses: {
    200: importsNow,
    ...refusals,
    404: { description: 'No such import (problem details)' },
    409: {
      description:
        'Something else names what it brought in (`vetora.import_in_use`), or the import is closed (`vetora.import_closed`) (problem details)',
    },
  },
})

export const closeImportsRoute = createRoute({
  method: 'post',
  path: '/api/p/{practiceId}/imports/close',
  middleware,
  summary: 'Close the import',
  description: 'The clinic has started: nothing more is brought in or taken back. It cannot be opened again.',
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: { 200: importsNow, ...refusals },
})

/** Every import on the wire. */
async function everyImport(): Promise<Imports> {
  const { closedAt, imports } = await importsMade()
  return {
    closedAt: closedAt?.toISOString() ?? null,
    imports: imports.map(({ importedAt, revertedAt, revertedBy, debtMinor, ...made }) => ({
      ...made,
      importedAt: importedAt.toISOString(),
      reverted: revertedAt && revertedBy ? { at: revertedAt.toISOString(), by: revertedBy } : null,
      debtMinor: Number(debtMinor),
      currency: 'AZN' as const,
    })),
  }
}

const changed = (c: Context<Env>) =>
  problem(c, 409, 'The clinic or the list changed since the preview', { errors: [{ path: ['key'], code: 'changed' }] })

/** What a list runs into beside a registration on screen, which waits for no import: read again, it is known. */
const LIST_KEYS = ['patient_microchip_number_idx', 'breed_species_name_ru_idx']

/** Bring a list in under its id, once, one import after the other; `refusal` is what is wrong with it. */
async function bringIn(
  c: Context<Env>,
  asked: { id: string; key: string },
  bring: () => Promise<Response | undefined>,
): Promise<Response | undefined> {
  await holdImports()
  const before = await importedUnder(asked.id)
  if (before) return before.previewKey === asked.key ? undefined : problem(c, 409, 'The id is another import')
  try {
    return await bring()
  } catch (error) {
    if (LIST_KEYS.includes(violatedKeyOf(error) ?? '')) return changed(c)
    throw error
  }
}

export const getImports: RouteHandler<typeof importsRoute, Env> = async (c) => c.json(await everyImport(), 200)

export const postClientPreview: RouteHandler<typeof previewClientsRoute, Env> = async (c) =>
  c.json((await planClientList(c.req.valid('json'))).preview, 200)

export const postDebtPreview: RouteHandler<typeof previewDebtsRoute, Env> = async (c) =>
  c.json((await planDebtList(c.req.valid('json'))).preview, 200)

export const putClientImport: RouteHandler<typeof importClientsRoute, Env> = async (c) => {
  const { fileName, key, ...list } = c.req.valid('json')
  const id = c.req.valid('param').importId
  const refused = await bringIn(c, { id, key }, async () => {
    const { preview, clients, breeds, patients } = await planClientList(list)
    if (preview.key !== key) return changed(c)
    await recordImport({
      id,
      kind: 'clients_pets',
      fileName,
      previewKey: key,
      clients: clients.length,
      patients: patients.length,
      breeds: breeds.length,
    })
    await bringClients(id, clients)
    await bringPatients(id, { breeds, patients })
  })
  return refused ?? c.json(await everyImport(), 200)
}

export const putDebtImport: RouteHandler<typeof importDebtsRoute, Env> = async (c) => {
  const { fileName, key, totalMinor, ...list } = c.req.valid('json')
  const id = c.req.valid('param').importId
  const refused = await bringIn(c, { id, key }, async () => {
    const { preview, debts } = await planDebtList(list)
    if (preview.key !== key) return changed(c)
    if (preview.totalMinor !== totalMinor) {
      return problem(c, 409, 'The list comes to another total', {
        errors: [{ path: ['totalMinor'], code: 'other_total' }],
      })
    }
    const debtMinor = BigInt(totalMinor)
    await recordImport({ id, kind: 'debts', fileName, previewKey: key, clients: debts.length, debtMinor })
    await bringOpeningDebts(id, debts)
  })
  return refused ?? c.json(await everyImport(), 200)
}

export const postRevertImport: RouteHandler<typeof revertImportRoute, Env> = async (c) => {
  await holdImports()
  const id = c.req.valid('param').importId
  if (!(await withoutOpeningDebts(id, () => revertImport(id)))) return problem(c, 404, 'No such import')
  return c.json(await everyImport(), 200)
}

export const postCloseImports: RouteHandler<typeof closeImportsRoute, Env> = async (c) => {
  await closeImports()
  return c.json(await everyImport(), 200)
}
