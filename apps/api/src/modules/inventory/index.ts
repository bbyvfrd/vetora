/**
 * The public interface of the Inventory module (spec 0001, "Repository layout"): the price list, loaded from a file by
 * `load-services`, searched by the visit page, and priced into an invoice line by billing (#25); and the products,
 * loaded from a file by `load-products`, and the stock `receive-stock` takes in (#42), searched by the visit page and
 * named by a prescription's lines (#43); the lots a product can be taken from, and what a dispense (#45)
 * or something given in the room (#46) takes; and the controlled drug register, read for a period (#56).
 */
export { loadInput } from './entries.js'
export {
  drugForLine,
  loadProducts,
  productForCharge,
  productList,
  productsById,
  productsFile,
  productToGive,
  speciesDoses,
} from './products.js'
export { deliveryFile, receiveInput, receiveStock } from './receipts.js'
export { controlledDrugs, drugRegister } from './register.js'
export {
  type LoadOutcome,
  loadServices,
  type PricedService,
  priceList,
  type ServiceEntry,
  serviceForLine,
  servicesFile,
} from './services.js'
export { batchesById, type MedicineAct, moveOut, referenceTo, type UsableLot, usableLots } from './stock.js'
