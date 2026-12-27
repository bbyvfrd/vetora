import type { ProductKind, Products } from '@vetora/contracts'
import { nameIn, nameOf } from '@vetora/documents'

/** A product as the visit page's cards and searches show it (#43, #46). */

type Product = Products['products'][number]

export { nameOf }

/** Its names in the other languages, which a search covers too. */
export const otherNames = ({ names }: Pick<Product, 'names'>, language: string) => [
  ...new Set(Object.values(names).filter((name): name is string => !!name && name !== nameIn(names, language))),
]

/**
 * A search's options, the products of these kinds: it covers the three names, as the price list's does, the
 * description, searched too, holding the other two.
 */
export const productOptions = (products: Product[], kinds: ProductKind | readonly ProductKind[], language: string) =>
  products
    .filter((product) => [kinds].flat().includes(product.kind))
    .map((product) => ({
      value: product.id,
      label: nameOf(product, language),
      description: otherNames(product, language).join(' · '),
    }))
