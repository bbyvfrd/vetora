/**
 * The public interface of the Inventory module (spec 0001, "Repository layout"): the price list, loaded from a file by
 * `load-services`, searched by the visit page, and priced into an invoice line by billing (#25); and the products,
 * loaded from a file by `load-products`, and the stock `receive-stock` takes in (#42), searched by the visit page and
 * named by a prescription's lines (#43); the lots a product can be taken from, and what a dispense (#45)
 * or something given in the room (#46) takes; and the controlled drug register, read for a period (#56); and what is on hand of every product, with one's batches and movements (#69), and the screen that takes a delivery in (#70);
 * and stock written off or moved, the places it is kept in (#71), and counting them (#72); and what is sold without a
 * prescription, taken from stock as its invoice is issued (#76); and what
 * everything on the shelves cost, for the owner's daily view (#114).
 */
export { type StockChangeOutcome, transferStock, writeOff } from './corrections.js'
export { closeCount, countById, openCount, saveCounted } from './counts.js'
export { loadInput } from './entries.js'
export { productStock, stockList } from './on-hand.js'
export { addStore, savePlace, stockPlaces } from './places.js'
export {
  addProduct,
  addService,
  changeProduct,
  changeService,
  listedProducts,
  listedServices,
} from './price-list.js'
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
export { receiveDelivery } from './receive.js'
export { controlledDrugs, drugRegister } from './register.js'
export {
  availableForSale,
  batchesSold,
  productForSale,
  returnSold,
  type Sold,
  saleProducts,
  takeSold,
} from './sales.js'
export {
  type LoadOutcome,
  loadServices,
  type PricedService,
  priceList,
  type ServiceEntry,
  serviceForLine,
  servicesFile,
} from './services.js'
export { onShelves } from './shelves.js'
export { batchesById, type MedicineAct, moveOut, referenceTo, type UsableLot, usableLots } from './stock.js'
