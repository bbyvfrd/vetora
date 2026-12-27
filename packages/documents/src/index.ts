/**
 * @vetora/documents: what the clinic prints for a client, once (ADR 0018): each document as a sheet of the design system
 * that takes its contents and a language, shown by the web app and printed to PDF by the renderer; and how both write
 * a name, an amount and a weight.
 */
export { DocumentSheet, type DocumentSheetProps, documentTitle } from './DocumentSheet.js'
export {
  amountIn,
  fullName,
  NBSP,
  nameIn,
  nameOf,
  unitWords,
  weightIn,
  weightParts,
  wordsIn,
} from './words.js'
