---
status: accepted
date: 2026-12-27
---

# An import keeps no file, and its manager takes it back

Spec 0002 has an import as a stored file with a preview state, taken back by the migrator from the server. Built that way, a list of everybody's phones would sit in the storage beside the records made of it, a preview nobody applied would sit in the database, and a clinic with a bad import on its first day would wait for somebody at the server. So, amending spec 0002 (`import_batch`, "Security model", `payment_allocation`):

- **The browser reads the file and sends its rows.** `import_batch` has no `file_id` and no `status`: a row is an import that was applied, with the file's name and its counts, and `reverted_at` says when it was taken back. The preview is worked out from the rows and written nowhere; the import carries its key, a hash of what it would do, and is refused when that has changed.
- **`revert_import(batch)`** is a function of the practice's schema, owned by the migrator and called by the practice's role: the one way anything is deleted. It refuses a batch already taken back, and every batch once `go_live_at` is set (`vetora.import_closed`); it deletes what the batch wrote and nothing else, so a row of anybody else's that names one stops it whole (`vetora.import_in_use`). Each deletion is in the audit log under the manager (IN-1), which spec 0002 had as `migration:<name>`.
- **`breed` carries `import_batch_id` too**, since a list with its columns mixed up would otherwise leave its words among the breeds. A breed something else uses by then stays.
- **What was paid ahead settles an opening debt as it comes in**, and that `payment_allocation` carries `import_batch_id` too: the import is taken back with it, and the money is ahead again.
- **An opening debt is settled as an invoice is.** `payment_allocation` names an invoice or an opening `ledger_entry`, one of the two. A refund releases the newest invoice first and the opening debt last, being the oldest. A client has one opening debt at most, above zero.
- **Go live closes the import**: `go_live_at` is set by the manager, once.
