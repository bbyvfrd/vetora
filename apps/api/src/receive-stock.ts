import { fileCommand } from './file-command.js'
import { deliveryFile, receiveInput, receiveStock } from './modules/inventory/index.js'

/**
 * `receive-stock`: takes one supplier's delivery into stock from a file (spec #41, "Commands"; stories 8 to 12; #42),
 * until feature 9's receiving screen. Locally `pnpm --filter @vetora/api receive-stock -- --practice alfa --file
 * delivery.json --received-by dr.leyla`; on a server `node apps/api/dist/receive-stock.js …` through `kamal app exec`.
 * `--received-by` is the username of the staff member who received it, whom every row names (IN-1). The file is a JSON
 * object:
 *
 *   { "documentNumber": "INV-118", "supplier": "Baku Vet Supply",
 *     "location": "Nərimanov", "stockLocation": "Anbar",
 *     "lines": [{ "product": "Meloxicam 0.5 mg/ml", "lotNumber": "MX-2207", "expiryOn": "2028-03-31",
 *                 "quantity": 30, "costTotalMinor": 1950, "currency": "AZN" }] }
 *
 * `location` (the branch) and `stockLocation` may be left out while the practice has only one to mean. A line's
 * product is one of its names in any language, its quantity in the product's stock unit, its cost what the whole line
 * cost in minor units, or null when that is not known. A batch already at the stock location is topped up. Writes as
 * the migrator, audited as `migration:receive-stock` with the staff member as the actor.
 *
 * Exit codes: 0 the delivery is in stock, 1 an argument or the file is invalid, the practice, the staff member, the
 * stock location or a product is unknown, the document was already received from this supplier, a batch is on the shelf
 * with another expiry date or quarantined, or the run did not complete (and nothing was written).
 */
const lineProblems = {
  'unknown-product': 'the product on this line is not on the list, or two have its name; nothing was written',
  'expiry-differs': 'the batch on this line is in stock with another expiry date; nothing was written',
  quarantined: 'the batch on this line is quarantined; nothing was written',
}

process.exitCode = await fileCommand({
  command: 'receive-stock',
  usage: 'usage: receive-stock --practice <code> --file <delivery.json> --received-by <username>',
  options: { practiceCode: 'practice', receivedBy: 'received-by' },
  input: receiveInput,
  file: deliveryFile,
  fileName: 'delivery file',
  fileHolds: 'a delivery',
  run: async ({ migratorUrl, input, file, log }) => {
    const outcome = await receiveStock({ migratorUrl, ...input, delivery: file })
    switch (outcome.status) {
      case 'received':
        log.info({ receiptId: outcome.receiptId, lines: outcome.lines }, 'stock received')
        return 0
      case 'no-practice':
        log.fatal('no active practice has this code; nothing was written')
        return 1
      case 'no-staff-member':
        log.fatal('no active staff member of the practice has this username; nothing was written')
        return 1
      case 'no-stock-location':
        log.fatal(
          { found: outcome.found },
          'the file must name one stock location, by location and stockLocation; nothing was written',
        )
        return 1
      case 'already-received':
        log.fatal('this document was already received from this supplier; nothing was written')
        return 1
      case 'line-refused':
        log.fatal({ line: outcome.line }, lineProblems[outcome.problem])
        return 1
    }
  },
})
