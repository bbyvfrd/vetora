/**
 * The public interface of the Inventory module (spec 0001, "Repository layout"): the price list, loaded from a file by
 * `load-services`, searched by the visit page, and priced into an invoice line by billing (#25); and the products,
 * loaded from a file by `load-products`, and the stock `receive-stock` takes in (#42), searched by the visit page and
 * named by a prescription's lines (#43); the lots a product can be taken from, and what a dispense takes (#45).
 */
export { loadInput } from './entries.js'
export {
  drugForLine,
  loadProducts,
  productForCharge,
  productList,
  productsById,
  productsFile,
  speciesDoses,
} from './products.js'
export { deliveryFile, receiveInput, receiveStock } from './receipts.js'
export {
  type LoadOutcome,
  loadServices,
  type PricedService,
  priceList,
  type ServiceEntry,
  serviceForLine,
  servicesFile,
} from './services.js'
export { batchesById, moveDispensed, type UsableLot, usableLots } from './stock.js'
