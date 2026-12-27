# Grilling feature 10: counter sales

What the `/grill-with-docs` session of 2026-12-27 decided about feature 10. Jeff asked for the roadmap to be built without stopping for approval (2026-12-25), so each question was answered with its recommendation and logged for him to change. Its inputs were `docs/domain.md` (§2.3, BL-1, RX-3), spec 0002 (Billing and Payments, Inventory), ADR 0012, and the invoice, payment and stock code on `main`. What it changes in spec 0002 is ADR 0014.

## Decisions

- **A sale is an invoice with no visit.** The Pharmacy page (the glossary's word for sales over the counter) lists a day's sales; New sale opens an empty one. Products are searched and added, their quantities change, a discount is given, and Take payment issues it, by the same card, dialogs and rules as a visit's invoice. A sale somebody walked away from stays a draft in the list and can be cancelled.
- **A client or nobody.** A registered client can be named while the sale is a draft; then it can be paid in part, or put on their account. With nobody named it is issued only paid in full, in the same transaction.
- **What can be sold**: an active product that is neither prescription only nor controlled. The search shows the others with the reason, so a receptionist can tell the client why. Food, preventatives and accessories do not have to be of the `retail` kind.
- **Stock leaves when the sale is issued**, not while it is typed, so an abandoned draft holds nothing. The batches are taken by the system, the first to expire first, over every place of the branch; the lines name them afterwards. Nobody chooses a batch at the counter, since the speed of the queue is worth more than the choice, and the shelf is kept in that order anyway.
- **Selling more than there is** is refused when the sale is issued, naming the product; the card warns before.
- **A return or a mistake** is Correct invoice (ADR 0012): the stock of the sale goes back to its batches, a draft takes its place, lines are removed or changed, the money that is too much is refunded, and it is issued again. When everything comes back, the money is refunded and the draft is cancelled. Goods that cannot be sold again are then written off on the Stock page, with the reason.
- **Who**: whoever invoices sells (receptionist, assistant, veterinarian, manager). A refund stays a receptionist's or a manager's.
- **A visit's invoice takes products too**, by the same line and the same search: the owner who buys food after a visit pays one invoice.

## Left out, and why

- **Barcodes**: products have none yet; the search takes a name. Feature 16's import is where the codes would come from.
- **Choosing the batch by hand**, until a clinic asks.
- **Services without a visit** (a nail trim): the visit's invoice does it.
- **Registering a client from the sale**: New visit registers them.
- **Printing**: feature 14 prints every invoice, a sale's too.

## Tickets

1. **Sell over the counter**: the draft, the search, the stock at issue, the payment, for a client and for nobody.
2. **Returns and the day's sales**: correct, refund and cancel a sale; the Pharmacy page's list; products on a visit's invoice.
