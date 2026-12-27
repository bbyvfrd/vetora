# Grilling feature 16: client and pet import

What the `/grill-with-docs` session of 2026-12-27 decided about feature 16. Jeff asked for the roadmap to be built without stopping for approval (2026-12-25), so each question was answered with its recommendation and logged for him to change. Its inputs were the scope's done when, spec 0002 (`import_batch`, `opening_balance`, `go_live_at`, the revert path), BL-5, BL-6 and PT-1 of `docs/domain.md`, the settlement of feature 7 (spec #59) as built, `read-excel-file` 9.3.20 as published, and the code on `main`. What it changes in the specs is ADR 0021.

## Facts

- **Nobody's list looks like another's.** Clinics keep theirs in Excel, one row for an animal with its owner repeated, or in a notebook. The columns' names and order are their own.
- **`payment_allocation` settles invoices alone**, and what a client owes at the counter is the sum of their unpaid invoices less what they paid ahead. An opening debt is in the balance and in neither of the two, so a payment for it would stand as a prepayment and settle the next visit.
- **`practice_settings.go_live_at`** exists since the first migration, is set once, and nothing sets it.
- **The practice's role deletes nothing** (IN-6). A function owned by the migrator can, called by the practice's role, and the audit trigger still finds the person in `app.actor_id`.
- **Breeds are the clinic's own words**: `breed` has one name at least, and nothing takes a breed off the list.
- **A phone is required when a client is registered on screen**; the table does not ask for one.
- **`read-excel-file`** reads an `.xlsx` in the browser into rows of text, numbers, booleans and dates.

## Decisions

- **The browser reads the file, the API is sent its rows.** Excel workbooks (`.xlsx`) and CSV in UTF-8. The API then needs no reader for a stranger's file, and the file itself, a list of everybody's phones, is kept nowhere.
- **The person says which column is what.** The usual headings in three languages are recognised by themselves; every one can be changed. A blank list to fill in can be downloaded.
- **A row is an animal with its owner**; a row with an owner alone is fine. Rows of one phone and one name are one owner. A single column with the whole name is read as last name, first name, patronymic.
- **Nothing is written by the preview.** It is worked out from the rows each time: what is new, what the clinic already has, what the list says twice, and what is wrong, row by row. The import sends the same rows with the preview's key and is refused when the answer would no longer be the same.
- **Known**: the same phone and the same name is the same client, and their animal of the same name and species is the same animal; both are left as they are, and a known client's new animal is added to them.
- **Doubtful**: one phone with another name, or one name with another phone, is brought in as a new client and marked, since a family shares a phone.
- **Wrong**: a row with a word nobody can read (a species, a sex, a date, a phone, a microchip) is left out and says why; the others are brought in.
- **A client without a phone** is brought in and marked.
- **A breed the clinic does not have** is added in the language of the list.
- **A year alone** is a birth date on 1 January, marked as roughly known.
- **Debts are a list of their own**, brought in after the clients: a client, found by phone and name, and an amount. The manager types the total by the clinic's own books, and nothing is written until the list comes to exactly that.
- **An opening debt is settled like an invoice**: after the invoice being paid, before every other. A payment, a refund and a client's account know it.
- **What a client paid ahead** (an amount below zero) is not brought in: there is no payment behind it to settle an invoice with.
- **Undo** takes back one import whole, by the manager, on the same page. It is refused when anything else already names what it brought: a visit, a payment, an animal added by hand.
- **Closing the import** is the clinic's go live: from then on nothing more is brought in and nothing is taken back. The manager does it, once, with a warning.
- **Only the manager** imports.

## Left out, and why

- **Weights, visits, vaccinations and prices from a file**: each clinic's are different, and a chart starts from what the vet sees. Prices have `load-services` and `load-products`.
- **Addresses and notes**: the client's page has no place for them yet, so they would vanish.
- **Correcting a row on the page**: the list is corrected in Excel and chosen again.
- **`.xls`, and CSV in an old Windows encoding**: Excel saves either as a workbook.

## Tickets

1. **Clients and pets from a list**, with the preview.
2. **An import is taken back**, until the import is closed.
3. **Debts**: an opening debt that payments settle, and their list with its total.
