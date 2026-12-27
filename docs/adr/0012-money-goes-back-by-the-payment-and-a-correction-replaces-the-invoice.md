---
status: accepted
date: 2026-12-25
---

# Money goes back by the payment it came in with, and a correction replaces the invoice

Spec 0002 models a refund as a negative `payment`, a void as a reversing ledger entry with an "optional replacement invoice", and a closed day as one that rejects payments. Grilling feature 8 (`docs/research/2026-12-25-grilling-feature-8.md`) found four gaps. A refund names no payment, so nothing says how much of a payment is still there to give back or to settle an invoice with. A dispense must keep exactly one invoice line (RX-3), so a void with no replacement would leave a medicine charged nowhere. An invoice wide discount "is reapplied when draft lines change", but no column remembers it. And a clinic that closes its till at 18:00 still takes money at 18:20.

We decide:

- **`payment` gains `refund_of_payment_id? → payment`**, set exactly when the amount is negative, and `received_minor?`, the cash handed over. A payment's allocations and refunds together never exceed it, checked at commit (`vetora.incomplete_refund`). A refund allocates nothing itself: what it takes back from invoices is released by negative allocations of the original payment (`reverses_allocation_id`).
- **An issued invoice is voided only with its replacement**, a draft that carries its lines over, in one transaction: status, `void_reason` and `replaced_by_invoice_id`, the charge reversed, its allocations released (`vetora.incomplete_void`). That draft is never discarded, so its visit is not cancelled either. What was paid of the void invoice is allocated to the draft at once, the only draft anything is allocated to: nothing else the client owes takes it, a refund of that payment takes it back first, and what the draft then does not need goes back to the client when it is issued. `invoice_line`'s keys on `dispense_event_id` and `administration_id` are unique per invoice; the deferred checks of a dispense and an administration look for the line on the visit's live invoice, of which there is one.
- **`invoice` gains `discount_percent?`, `discount_minor?` and `discount_reason?`**, the discount on the whole invoice while it stands, and `invoice_line` gains `discount_percent?`. The amounts on the lines stay the truth; these say how to work them out again.
- **A corrected `fiscal_receipt` is a new row that names the one it replaces** (`replaces_fiscal_receipt_id`), in place of spec 0002's `status` to flip: the table is append only, a payment has one first receipt and each receipt one replacement at most, and the current one is the one nothing replaces.
- **What is taken after a day is closed counts in the first day after it that is open.** `business_date` is that day; a payment dated to a closed one is still refused (`vetora.day_closed`).

This amends spec 0002's `invoice`, `invoice_line` and `payment` rows, its invoice lifecycle, and the "Record a payment" row of "Value sourcing". `due_on` waits for a client who pays on terms.

## Considered options

- **Refunds from the client's balance as a whole**: nearer to how the desk thinks of a prepayment, but no payment then knows what is left of it, and a fiscal register asks which receipt a return belongs to.
- **A void that returns the medicines to stock**: a return is a stock decision (an opened bottle does not go back on the shelf) and belongs to feature 9.
- **Reopening a closed day**: a closed count that can change is not a count.

## Consequences

- A visit always has one live invoice once anything was charged, voided ones behind it.
- The client's ledger shows a corrected invoice as three entries: the charge, its reversal, the new charge.
- Feature 10's counter sale, with no visit, uses the same correction.
