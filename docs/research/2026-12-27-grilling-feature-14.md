# Grilling feature 14: client printouts

What the `/grill-with-docs` session of 2026-12-27 decided about feature 14. Jeff asked for the roadmap to be built without stopping for approval (2026-12-25), so each question was answered with its recommendation and logged for him to change. Its inputs were ADR 0004, spec 0001 (Documents), spec 0002 (Documents and files), `docs/design.md` (Print), the design system's five document examples, `docs/domain.md` (§7.4, IN-2, OPEN-5, OPEN-14) and the code on `main`. What it changes in the specs is ADR 0018.

## Facts

- **Nothing runs jobs yet**: no worker process, no queue, no browser engine in the repo. `file` rows hold what people attach, and `file.patient_id` is required.
- **A prescription has no number**, and neither has a visit. An invoice has one.
- **The practice's name, address, phone and tax number** are in `practice_settings`; a branch has its own address and phone. There is no logo until feature 15 gives a place to put one.
- **Chromium prints the sheets as designed**: `page.pdf()` takes the size from `@page` with `preferCSSPageSize`, and page numbers in the margin come from the stylesheet.
- **Not found**: how long a veterinary prescription is valid in Azerbaijan, and the wording a consent form needs there (OPEN-5, OPEN-14). Both are for the lawyer.

## Decisions

- **Five documents**: the prescription (A5), the discharge summary, the invoice, the vaccination certificate feature 13 left for this one, and the consent form (A4).
- **The language** starts as the client's, or the practice's for a sale to nobody, and is changed in the preview. The preview shows the sheet itself.
- **A draft** says so across the page and prints from the browser. **What is final** is saved as a PDF, which opens in a new tab to print or save.
- **The prescription** has every line of an issued prescription, with the animal's last weight. A line the clinic hands over itself says so. When one is a controlled medicine, a sentence says that the state's own form is needed. It says no "valid until", because nobody has told us how long.
- **The discharge summary** reads as the visit does now, with its amendments: the diagnoses, the treatment, the recommendations, what to give at home from the issued prescriptions, and the next visit, booked or asked for. It leaves out why they came, the history and the examination. A section with nothing in it is left out.
- **The invoice** has the lines, the discounts, what was paid and what is owed. A sale over the counter prints the same way.
- **The certificate** lists the vaccinations, those from elsewhere marked as such, and says that it does not replace the veterinary passport. Dewormings are left out.
- **The consent form** asks for what (an operation, anaesthesia, another procedure, euthanasia) and what exactly, in the vet's words, and prints the statement for it with a line to sign. It is offered at any time.
- **Who**: everybody who reads records prints them. The vet's name stands by the line to sign: whoever issued the prescription, whose visit it was, or, on a certificate and a consent form, the vet who prints it; somebody else leaves the line for a vet's hand.
- **Where**: a Print button on each prescription and on the invoice, a Documents card on the visit's page and on the animal's, with what was issued.

## Left out, and why

- **The receipt on 80 mm paper**: the fiscal receipt comes from the clinic's till, and the invoice shows what was paid.
- **Estimates**, which come with slice 8.
- **Taking back an issued document**: it says what was so when it was printed.
- **Sending a document to the client**: OPEN-9.

## Tickets

1. **A prescription printed**: the renderer, the issued document, the preview, the draft's mark.
2. **The discharge summary and the invoice.**
3. **The vaccination certificate and the consent form.**
