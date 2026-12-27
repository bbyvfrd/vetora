import { fileCommand } from './file-command.js'
import { loadInput, loadProducts, productsFile } from './modules/inventory/index.js'

/**
 * `load-products`: loads a practice's products and their doses from a file (spec #41, "Commands"; stories 1 to 6;
 * #42), a new clinic's first; its manager keeps them from then on (#106). Locally `pnpm --filter @vetora/api load-products -- --practice alfa --file
 * products.json`; on a server `node apps/api/dist/load-products.js …` through `kamal app exec`. The file is a JSON
 * array, one object per product:
 *
 *   [{ "names": { "az": "Meloksikam 0,5 mq/ml", "ru": "Мелоксикам 0,5 мг/мл", "en": "Meloxicam 0.5 mg/ml" },
 *      "kind": "drug", "stockUnit": "ml", "packSize": 10, "strength": "0.5 mg/ml",
 *      "concentration": { "amount": 0.5, "unit": "mg" }, "isControlled": false, "requiresPrescription": true,
 *      "priceMinor": 120, "currency": "AZN", "minStock": 20,
 *      "doses": [{ "species": "dog", "route": "oral", "defaultPerKg": 0.1, "maxPerKg": 0.2, "unit": "mg" }] }]
 *
 * `kind` is drug, consumable or retail; `stockUnit` ml, tablet, piece, gram or ampoule, which the price (minor units,
 * IN-4) and the concentration are per one of; a substance unit mcg, mg, g or iu; `route` oral, subcutaneous,
 * intramuscular, intravenous, topical, eye or ear, left out for a dose that holds for any. `packSize`, `strength`,
 * `concentration`, `minStock` (below it the product is running low), `maxPerKg` and `doses` may be left out. A controlled product requires a prescription, and every
 * movement of its stock enters the controlled drug register (feature 7). Each entry is matched to a product by its name in any
 * language, so a rerun changes prices and doses without doubling any (the inventory module's loadProducts()). Writes
 * as the migrator, audited as `migration:load-products`.
 *
 * Exit codes: 0 every entry is on the list, 1 an argument or the file is invalid, the practice is unknown, an entry is
 * ambiguous, changes the stock unit of a product in use or whether it is controlled, or names an unknown species, or
 * the run did not complete (and nothing was written).
 */
process.exitCode = await fileCommand({
  command: 'load-products',
  usage: 'usage: load-products --practice <code> --file <products.json>',
  options: { practiceCode: 'practice' },
  input: loadInput,
  file: productsFile,
  fileName: 'products file',
  fileHolds: 'a list of products',
  run: async ({ migratorUrl, input, file, log }) => {
    const outcome = await loadProducts({ migratorUrl, practiceCode: input.practiceCode, products: file })
    switch (outcome.status) {
      case 'loaded':
        log.info({ added: outcome.added, updated: outcome.updated, unchanged: outcome.unchanged }, 'products loaded')
        return 0
      case 'no-practice':
        log.fatal('no active practice has this code; nothing was written')
        return 1
      case 'ambiguous':
        log.fatal(
          { entry: outcome.entry },
          'this entry means the same product as an earlier one, or two products on the list; nothing was written',
        )
        return 1
      case 'in-use':
        log.fatal(
          { entry: outcome.entry },
          'this entry changes the stock unit of a product that has stock or prescriptions, or whether it is controlled; nothing was written',
        )
        return 1
      case 'unknown-species':
        log.fatal({ entry: outcome.entry }, 'this entry has a dose for an unknown species; nothing was written')
        return 1
    }
  },
})
