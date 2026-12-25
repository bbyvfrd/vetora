# Grilling feature 7: the controlled drug register

What the `/grill-with-docs` session of 2026-12-25 decided about feature 7. Jeff asked for the roadmap to be built without stopping for approval (2026-12-25), so each question was answered with its recommendation and logged for him to change. Its inputs were `docs/domain.md` (§5.5, §8.3 RX-1 to RX-5, OPEN-5), spec 0002 (the `controlled_drug_entry` row, `record_controlled_entry()`, AC-12), ADR 0004 and ADR 0010, and the feature 6 code on `main`.

## Decisions

- **The interim rule stands.** OPEN-5 is still with the lawyer: the register is required, per administration, one signature, kept 7 years. Nothing is ever deleted, so the 7 years need no code. The answer is needed before a real clinic keeps controlled drugs in vetora.
- **The database writes the register, not the app** (ADR 0011). Every stock movement of a controlled product makes its entry in the same statement, so a movement without an entry cannot exist and no future writer (counts, returns, transfers) can forget it.
- **The signature is the login of the person who acted** (IN-1): who dispensed, who gave, who received the delivery. A second signature or a PIN comes with feature 15 if the lawyer asks for one.
- **Numbered and balanced per product and location**, as spec 0002 has it. The balance is the shelf's: all batches of the drug at that location.
- **Clinical staff only.** A receptionist cannot dispense a controlled drug; an assistant and a veterinarian can. Easy to relax.
- **Tied to a visit.** Each dispense and administration names its visit and patient. A visit at which one happened can already not be cancelled (feature 6). The drug may leave before the vet completes the note, so the register shows such an entry as "Visit not completed" until it is (RX-2), and does not block the owner at the desk.
- **What was given and what was taken.** Half an ampoule given takes a whole one: the register shows both, so the rest that was discarded can be read from it.
- **A controlled product stays one.** `is_controlled` cannot change once the product has stock, in either direction: a register that starts in the middle has no true balance.
- **The page.** Controlled drugs in the rail, for managers and veterinarians: a drug, a period, the balance before it, the entries, the balance after it, and Print. The printed register is an A4 sheet per drug in the language of the app, with the clinic's name and a line for the responsible person's signature.

## Tickets

1. **A controlled drug enters the register as it moves**: the table, its trigger, the freeze, the loader's gate lifted, the clinical staff rule, and the word on the medicine's forms.
2. **Read and print the register**: the routes, the page and the sheet.
