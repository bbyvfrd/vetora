import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  BranchInput,
  BranchPath,
  ChangeHeaders,
  ClinicChange,
  ClinicSettings,
  LOGO_MAX_BYTES,
  LOGO_MAX_KB,
  Logo,
  NewBranchPath,
  NewLogo,
  PracticeHeaders,
  PracticePath,
  versionOfTag,
} from '@vetora/contracts'
import type { Context } from 'hono'
import { addBranch, changeBranch, changeClinic, clinicSettings } from '../modules/identity-access/index.js'
import { addStore } from '../modules/inventory/index.js'
import { addFirstRoom } from '../modules/scheduling/index.js'
import { logoTypeOf, readLogo, removeLogo, setLogo } from '../platform/logo.js'
import { problem } from '../platform/problem.js'
import { StorageUnavailable } from '../platform/storage.js'
import type { Env } from './env.js'
import { receiveFile } from './files.js'
import { practiceRoute, refusals } from './practice-context.js'
import { waitForStorage } from './turns.js'

/**
 * The clinic's details, its logo and its branches, kept by the manager (spec #100, stories 8 to 10; ADR 0020; #104).
 * What a document printed from now on says; what was issued stays as it was.
 */

const settingsAnswer = {
  description: 'The clinic as it stands',
  content: { 'application/json': { schema: ClinicSettings } },
}
const stale = { description: 'Somebody changed it since: read it again (problem details)' }
const nameTaken = 'The practice has a branch of this name (`name_taken`)'
const notLogo = 'Not a PNG or a JPEG'
const storageDown = {
  description: 'The practice is being updated, or the storage did not answer (problem details)',
}

export const settingsRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/settings',
  middleware: practiceRoute('keepClinicDetails'),
  summary: 'The clinic and its branches',
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: { 200: settingsAnswer, ...refusals },
})

export const changeSettingsRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/settings',
  middleware: practiceRoute('keepClinicDetails'),
  summary: "Change the clinic's details",
  description: 'What is printed from now on, and after how many minutes a shared computer locks.',
  request: {
    params: PracticePath,
    headers: ChangeHeaders,
    body: { content: { 'application/json': { schema: ClinicChange } }, required: true },
  },
  responses: { 200: settingsAnswer, ...refusals, 412: stale },
})

export const logoRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/settings/logo',
  middleware: [waitForStorage, practiceRoute('keepClinicDetails')],
  summary: "The clinic's logo",
  description: 'The image itself, in a `data:` address.',
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: {
    200: { description: 'The logo', content: { 'application/json': { schema: Logo } } },
    ...refusals,
    503: storageDown,
  },
})

export const setLogoRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/settings/logo',
  middleware: [
    receiveFile('keepClinicDetails', {
      maxBytes: LOGO_MAX_BYTES,
      tooLarge: `The logo is larger than ${LOGO_MAX_KB} KB`,
      isTaken: async (sent) => (await logoTypeOf(sent)) !== undefined,
      notTaken: notLogo,
    }),
    practiceRoute('keepClinicDetails'),
  ],
  summary: 'Set the logo',
  description: `A PNG or a JPEG of ${LOGO_MAX_KB} KB or less, told by its first bytes, in place of any other.`,
  request: {
    params: PracticePath,
    headers: PracticeHeaders,
    body: { content: { 'multipart/form-data': { schema: NewLogo } }, required: true },
  },
  responses: {
    200: settingsAnswer,
    ...refusals,
    413: { description: `The logo is larger than ${LOGO_MAX_KB} KB (problem details)` },
    415: { description: `${notLogo} (problem details)` },
    503: storageDown,
  },
})

export const removeLogoRoute = createRoute({
  method: 'delete',
  path: '/api/p/{practiceId}/settings/logo',
  middleware: practiceRoute('keepClinicDetails'),
  summary: 'Remove the logo',
  description: 'Documents have the name alone from now on; the image stays for those already issued.',
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: { 200: settingsAnswer, ...refusals },
})

export const addBranchRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/locations/{locationId}',
  middleware: practiceRoute('keepClinicDetails'),
  summary: 'Add a branch',
  description:
    'With its Store and its first room, as the first branch has. The id is a UUID v7 the client generates: the same again changes nothing.',
  request: {
    params: NewBranchPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: BranchInput } }, required: true },
  },
  responses: {
    200: settingsAnswer,
    ...refusals,
    409: { description: `${nameTaken}, or the id is another branch (problem details)` },
  },
})

export const changeBranchRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/locations/{locationId}/details',
  middleware: practiceRoute('keepClinicDetails'),
  summary: 'Change a branch',
  request: {
    params: BranchPath,
    headers: ChangeHeaders,
    body: { content: { 'application/json': { schema: BranchInput } }, required: true },
  },
  responses: {
    200: settingsAnswer,
    ...refusals,
    404: { description: 'No such branch (problem details)' },
    409: { description: `${nameTaken} (problem details)` },
    412: stale,
  },
})

async function settingsNow(): Promise<ClinicSettings> {
  const { language: _, ...settings } = await clinicSettings()
  return settings
}

const refusedName = (c: Context<Env>) =>
  problem(c, 409, 'The name is taken', { errors: [{ path: ['name'], code: 'name_taken' }] })

export const getSettings: RouteHandler<typeof settingsRoute, Env> = async (c) => c.json(await settingsNow(), 200)

export const putSettings: RouteHandler<typeof changeSettingsRoute, Env> = async (c) => {
  const version = versionOfTag(c.req.valid('header')['if-match'])
  if ((await changeClinic(c.req.valid('json'), version)) === 'stale') return problem(c, 412, 'Changed since')
  return c.json(await settingsNow(), 200)
}

export const getLogo: RouteHandler<typeof logoRoute, Env> = async (c) => {
  try {
    return c.json({ logo: await readLogo((await clinicSettings()).logoHash) }, 200)
  } catch (error) {
    if (error instanceof StorageUnavailable) return problem(c, 503, 'The logo could not be read')
    throw error
  }
}

export const putLogo: RouteHandler<typeof setLogoRoute, Env> = async (c) => {
  const { file } = c.req.valid('form')
  const type = await logoTypeOf(file)
  if (!type) return problem(c, 415, notLogo)
  try {
    await setLogo(file, type)
  } catch (error) {
    if (error instanceof StorageUnavailable) return problem(c, 503, 'The logo could not be stored')
    throw error
  }
  return c.json(await settingsNow(), 200)
}

export const deleteLogo: RouteHandler<typeof removeLogoRoute, Env> = async (c) => {
  await removeLogo()
  return c.json(await settingsNow(), 200)
}

export const putBranch: RouteHandler<typeof addBranchRoute, Env> = async (c) => {
  const id = c.req.valid('param').locationId
  switch (await addBranch(id, c.req.valid('json'))) {
    case 'name-taken':
      return refusedName(c)
    case 'taken':
      return problem(c, 409, 'The id is another branch')
    case 'added':
      await addStore(id, (await clinicSettings()).language)
      await addFirstRoom(id)
      break
    case 'existing':
  }
  return c.json(await settingsNow(), 200)
}

export const putBranchDetails: RouteHandler<typeof changeBranchRoute, Env> = async (c) => {
  const against = { id: c.req.valid('param').locationId, version: versionOfTag(c.req.valid('header')['if-match']) }
  switch (await changeBranch(against, c.req.valid('json'))) {
    case 'name-taken':
      return refusedName(c)
    case 'missing':
      return problem(c, 404, 'No such branch')
    case 'stale':
      return problem(c, 412, 'Changed since')
    case 'saved':
      return c.json(await settingsNow(), 200)
  }
}
