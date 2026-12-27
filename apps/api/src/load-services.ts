import { fileCommand } from './file-command.js'
import { loadInput, loadServices, servicesFile } from './modules/inventory/index.js'

/**
 * `load-services`: loads a practice's price list from a file (spec #18, "Commands"; story 18; #25), a new
 * clinic's first; its manager keeps it from then on (#105). Locally `pnpm --filter @vetora/api load-services -- --practice alfa --file services.json`; on a server
 * `node apps/api/dist/load-services.js …` through `kamal app exec`. The file is a JSON array, one object per service:
 *
 *   [{ "names": { "az": "Müayinə", "ru": "Осмотр", "en": "Consultation" },
 *      "category": "consultation", "priceMinor": 2500, "currency": "AZN" }]
 *
 * the price in minor units (2500 qəpik is 25,00 ₼; IN-4), the category one of consultation, procedure, lab, grooming,
 * boarding, other. Each entry is matched to a service by its name in any language, so a rerun updates prices and adds
 * new services without doubling any (the inventory module's loadServices()). Writes as the migrator, audited as
 * `migration:load-services`.
 *
 * Exit codes: 0 every entry is on the list, 1 an argument or the file is invalid, the practice is unknown, an entry is
 * ambiguous, or the run did not complete (and nothing was written).
 */
process.exitCode = await fileCommand({
  command: 'load-services',
  usage: 'usage: load-services --practice <code> --file <services.json>',
  options: { practiceCode: 'practice' },
  input: loadInput,
  file: servicesFile,
  fileName: 'services file',
  fileHolds: 'a list of services',
  run: async ({ migratorUrl, input, file, log }) => {
    const outcome = await loadServices({ migratorUrl, practiceCode: input.practiceCode, services: file })
    switch (outcome.status) {
      case 'loaded':
        log.info({ added: outcome.added, updated: outcome.updated, unchanged: outcome.unchanged }, 'services loaded')
        return 0
      case 'no-practice':
        log.fatal('no active practice has this code; nothing was written')
        return 1
      case 'ambiguous':
        log.fatal(
          { entry: outcome.entry },
          'this entry means the same service as an earlier one, or two services on the list; nothing was written',
        )
        return 1
    }
  },
})
