import { z } from 'zod'
import { Descriptions, NamesInput } from './descriptions.js'
import { SubstanceUnit } from './dose.js'
import { Currency, MinorUnits, ServiceCategory } from './invoices.js'
import { MedicineRoute } from './medicine-routes.js'
import { PracticePath } from './practice.js'
import { ProductKind, StockUnit } from './products.js'

/**
 * The price list as its manager keeps it (spec #100, stories 11 to 13; #105, #106): the services and the products with
 * their doses, those taken off it too. A price is what the next line is charged at, and changes no line there is.
 */

/** The longest a service's and a product's name may be, as the files `load-services` and `load-products` read have it. */
export const LISTED_NAME_MAX = 200
/** A million manat: past any price, and a slip of the finger is. */
const Price = MinorUnits.nonnegative().max(100_000_000)
/** A quantity on a label or in a dose: no more than a column of six decimals and as many digits needs. */
const Measure = z.number().positive().max(1_000_000)

const serviceFields = {
  names: NamesInput(LISTED_NAME_MAX),
  category: ServiceCategory,
  priceMinor: Price,
}

/** PUT /api/p/{practiceId}/price-list/services/{serviceId} request. */
export const NewService = z.object(serviceFields)
export type NewService = z.infer<typeof NewService>

/** PUT /api/p/{practiceId}/price-list/services/{serviceId}/details request: the service as it should stand. */
export const ServiceChange = z.object({ ...serviceFields, active: z.boolean() })
export type ServiceChange = z.infer<typeof ServiceChange>

/** The path of a service: a new one's id is a UUID v7 the client generates. */
export const NewServicePath = PracticePath.extend({ serviceId: z.uuidv7() })
export const ServicePath = PracticePath.extend({ serviceId: z.uuid() })

const listed = {
  id: z.uuid(),
  /** False once it is off the list: offered nowhere, and still on what it is on. */
  active: z.boolean(),
  currency: Currency,
  /** What the next change sends back in `If-Match`. */
  version: z.int().positive(),
}

/** GET /api/p/{practiceId}/price-list/services response, and what every change to one answers. */
export const ListedServices = z.object({
  services: z.array(z.object({ ...serviceFields, ...listed, names: Descriptions, priceMinor: MinorUnits })),
})
export type ListedServices = z.infer<typeof ListedServices>

/** The usual and the highest dose per kg for a species, by one route or by any (PT-3). */
export const ProductDose = z
  .object({
    speciesId: z.uuid(),
    /** Null for any. */
    route: MedicineRoute.nullable(),
    usualPerKg: Measure,
    /** Null when the clinic keeps none. */
    maxPerKg: Measure.nullable(),
    unit: SubstanceUnit,
  })
  .refine(({ usualPerKg, maxPerKg }) => maxPerKg === null || maxPerKg >= usualPerKg, {
    path: ['maxPerKg'],
    message: 'Not below the usual dose',
  })
export type ProductDose = z.infer<typeof ProductDose>

const productFields = {
  names: NamesInput(LISTED_NAME_MAX),
  kind: ProductKind,
  /** Fixed once the product is in use, and so is `isControlled`. */
  stockUnit: StockUnit,
  /** Stock units in a pack; null when it does not come in packs. */
  packSize: Measure.nullable(),
  /** As the label says it. */
  strength: z.string().trim().min(1).max(200).nullable(),
  /** The active substance in one stock unit; null leaves a dose by weight impossible to work out (RX-5). */
  concentration: z.object({ amount: Measure, unit: SubstanceUnit }).nullable(),
  isControlled: z.boolean(),
  requiresPrescription: z.boolean(),
  /** Per stock unit. */
  priceMinor: Price,
  /** Below it the product is running low; null for no minimum. */
  minStock: z.number().nonnegative().max(1_000_000).nullable(),
  /** One for each species and route. */
  doses: z.array(ProductDose).max(200),
}

type Checked = { isControlled: boolean; requiresPrescription: boolean; doses: ProductDose[] }
/** A controlled product needs a prescription (RX-4), and a species has one dose for a route. */
const checked = <Fields extends z.ZodType<Checked, Checked>>(fields: Fields) =>
  fields.superRefine(({ isControlled, requiresPrescription, doses }, ctx) => {
    if (isControlled && !requiresPrescription) ctx.addIssue({ code: 'custom', path: ['requiresPrescription'] })
    doses.forEach(({ speciesId, route }, index) => {
      if (doses.findIndex((dose) => dose.speciesId === speciesId && dose.route === route) < index) {
        ctx.addIssue({ code: 'custom', path: ['doses', index, 'speciesId'], message: 'repeated' })
      }
    })
  })

/** PUT /api/p/{practiceId}/price-list/products/{productId} request. */
export const NewProduct = checked(z.object(productFields))
export type NewProduct = z.infer<typeof NewProduct>

/** PUT /api/p/{practiceId}/price-list/products/{productId}/details request: the product as it should stand, with all its doses. */
export const ProductChange = checked(z.object({ ...productFields, active: z.boolean() }))
export type ProductChange = z.infer<typeof ProductChange>

/** The path of a product: a new one's id is a UUID v7 the client generates. */
export const NewProductPath = PracticePath.extend({ productId: z.uuidv7() })

/** GET /api/p/{practiceId}/price-list/products response, and what every change to one answers. */
export const ListedProducts = z.object({
  products: z.array(
    z.object({
      ...productFields,
      ...listed,
      names: Descriptions,
      priceMinor: MinorUnits,
      /** It has stock or prescriptions: its stock unit and whether it is controlled stay as they are. */
      inUse: z.boolean(),
    }),
  ),
})
export type ListedProducts = z.infer<typeof ListedProducts>
