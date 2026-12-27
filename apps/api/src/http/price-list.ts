import { createRoute, type RouteHandler } from '@hono/zod-openapi'
import {
  ChangeHeaders,
  ListedProducts,
  ListedServices,
  NewProduct,
  NewProductPath,
  NewService,
  NewServicePath,
  PracticeHeaders,
  PracticePath,
  ProductChange,
  ProductPath,
  ServiceChange,
  ServicePath,
  versionOfTag,
} from '@vetora/contracts'
import type { Context } from 'hono'
import {
  addProduct,
  addService,
  changeProduct,
  changeService,
  listedProducts,
  listedServices,
} from '../modules/inventory/index.js'
import { listSpecies } from '../modules/patient/index.js'
import { prescribedProducts } from '../modules/prescription-dispensing/index.js'
import { problem } from '../platform/problem.js'
import type { Env } from './env.js'
import { practiceRoute, refusals } from './practice-context.js'

/**
 * The price list as its manager keeps it (spec #100, stories 11 to 13; #105, #106): the services and the products with
 * their doses, the ones taken off it too. What the clinic works from day to day reads the active ones elsewhere.
 */

const servicesAnswer = {
  description: 'Every service',
  content: { 'application/json': { schema: ListedServices } },
}
const productsAnswer = {
  description: 'Every product',
  content: { 'application/json': { schema: ListedProducts } },
}
const nameTaken = 'Another entry has the name (`name_taken`, with its language in `errors`)'
const newRefusals = {
  ...refusals,
  409: { description: `${nameTaken}, or the id is another entry (problem details)` },
}
const changeRefusals = {
  ...refusals,
  404: { description: 'No such entry (problem details)' },
  409: { description: `${nameTaken} (problem details)` },
  412: { description: 'Somebody changed it since: read it again (problem details)' },
}

export const listedServicesRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/price-list/services',
  middleware: practiceRoute('keepPriceList'),
  summary: 'The services of the price list',
  description: 'Every service, those taken off the list too.',
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: { 200: servicesAnswer, ...refusals },
})

export const addServiceRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/price-list/services/{serviceId}',
  middleware: practiceRoute('keepPriceList'),
  summary: 'Add a service',
  description: "In the practice's currency. The id is a UUID v7 the client generates: the same again changes nothing.",
  request: {
    params: NewServicePath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewService } }, required: true },
  },
  responses: { 200: servicesAnswer, ...newRefusals },
})

export const changeServiceRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/price-list/services/{serviceId}/details',
  middleware: practiceRoute('keepPriceList'),
  summary: 'Change a service',
  description:
    'Its names, category and price, and whether it is on the list. A line of an invoice keeps the name and the price it was added with (IN-4).',
  request: {
    params: ServicePath,
    headers: ChangeHeaders,
    body: { content: { 'application/json': { schema: ServiceChange } }, required: true },
  },
  responses: { 200: servicesAnswer, ...changeRefusals },
})

export const listedProductsRoute = createRoute({
  method: 'get',
  path: '/api/p/{practiceId}/price-list/products',
  middleware: practiceRoute('keepPriceList'),
  summary: 'The products of the price list',
  description: 'Every product with its doses, those taken off the list too.',
  request: { params: PracticePath, headers: PracticeHeaders },
  responses: { 200: productsAnswer, ...refusals },
})

const noSpecies = {
  description: 'No such product, or a dose for a species the practice does not have (problem details)',
}

export const addProductRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/price-list/products/{productId}',
  middleware: practiceRoute('keepPriceList'),
  summary: 'Add a product',
  description:
    "With its doses, in the practice's currency. The id is a UUID v7 the client generates: the same again changes nothing.",
  request: {
    params: NewProductPath,
    headers: PracticeHeaders,
    body: { content: { 'application/json': { schema: NewProduct } }, required: true },
  },
  responses: { 200: productsAnswer, ...newRefusals, 404: noSpecies },
})

export const changeProductRoute = createRoute({
  method: 'put',
  path: '/api/p/{practiceId}/price-list/products/{productId}/details',
  middleware: practiceRoute('keepPriceList'),
  summary: 'Change a product',
  description:
    'All of it, its doses too: one left out is taken off. Of a product in use the stock unit, and whether it is controlled, do not change (`vetora.frozen_record`).',
  request: {
    params: ProductPath,
    headers: ChangeHeaders,
    body: { content: { 'application/json': { schema: ProductChange } }, required: true },
  },
  responses: { 200: productsAnswer, ...changeRefusals, 404: noSpecies },
})

const servicesNow = async () => ({
  services: (await listedServices()).map((item) => ({ ...item, priceMinor: Number(item.priceMinor) })),
})

async function productsNow() {
  const [products, prescribed] = [await listedProducts(), await prescribedProducts()]
  return {
    products: products.map(({ received, ...item }) => ({
      ...item,
      priceMinor: Number(item.priceMinor),
      inUse: received || prescribed.has(item.id),
    })),
  }
}

type Outcome = Awaited<ReturnType<typeof changeService>>

/** Why an entry was not saved; undefined when it was. */
function notSaved(c: Context<Env>, outcome: Outcome) {
  switch (outcome.status) {
    case 'saved':
      return undefined
    case 'name-taken':
      return problem(c, 409, 'The name is taken', {
        errors: [{ path: ['names', outcome.language], code: 'name_taken' }],
      })
    case 'taken':
      return problem(c, 409, 'The id is another entry')
    case 'missing':
      return problem(c, 404, 'No such entry')
    case 'stale':
      return problem(c, 412, 'Changed since')
  }
}

/** Whether every dose is for a species of the practice. */
async function speciesKnown(doses: { speciesId: string }[]): Promise<boolean> {
  if (doses.length === 0) return true
  const known = new Set((await listSpecies()).map(({ id }) => id))
  return doses.every(({ speciesId }) => known.has(speciesId))
}

export const getListedServices: RouteHandler<typeof listedServicesRoute, Env> = async (c) =>
  c.json(await servicesNow(), 200)

export const putService: RouteHandler<typeof addServiceRoute, Env> = async (c) =>
  notSaved(c, await addService(c.req.valid('param').serviceId, c.req.valid('json'))) ?? c.json(await servicesNow(), 200)

export const putServiceDetails: RouteHandler<typeof changeServiceRoute, Env> = async (c) => {
  const against = { id: c.req.valid('param').serviceId, version: versionOfTag(c.req.valid('header')['if-match']) }
  return notSaved(c, await changeService(against, c.req.valid('json'))) ?? c.json(await servicesNow(), 200)
}

export const getListedProducts: RouteHandler<typeof listedProductsRoute, Env> = async (c) =>
  c.json(await productsNow(), 200)

export const putProduct: RouteHandler<typeof addProductRoute, Env> = async (c) => {
  const input = c.req.valid('json')
  if (!(await speciesKnown(input.doses))) return problem(c, 404, 'No such species')
  return notSaved(c, await addProduct(c.req.valid('param').productId, input)) ?? c.json(await productsNow(), 200)
}

export const putProductDetails: RouteHandler<typeof changeProductRoute, Env> = async (c) => {
  const against = { id: c.req.valid('param').productId, version: versionOfTag(c.req.valid('header')['if-match']) }
  const input = c.req.valid('json')
  if (!(await speciesKnown(input.doses))) return problem(c, 404, 'No such species')
  return notSaved(c, await changeProduct(against, input)) ?? c.json(await productsNow(), 200)
}
