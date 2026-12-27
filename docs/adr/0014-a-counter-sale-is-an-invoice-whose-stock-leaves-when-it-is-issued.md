---
status: accepted
date: 2026-12-27
---

# A counter sale is an invoice whose stock leaves when it is issued

Spec 0002 puts a lot on a `sale` line and asks for its movement at issue. A draft would then hold a batch that may be empty or expired by the time it is issued, one line could not take from two batches, and a correction (ADR 0012) would have to decide whose stock the void invoice's lines are.

So, amending spec 0002 ("Billing and Payments", "Inventory"):

- **A `sale` line names its product, never a lot.** `stock_movement` gains `invoice_line_id`, for its kinds `sale` and `return`, and a line may have several. What a sale line took is the sum of its movements: its quantity once its invoice is issued, nothing while it is a draft, removed, void or discarded. The deferred `assert_sale()` holds that at commit (`vetora.incomplete_sale`), whatever moved the invoice or its stock.
- **The batches are taken at issue, the first to expire first,** over every place of the branch, their lots locked in one order (product, batch, lot id) before any is read.
- **A void sale gives its stock back** to the lots it took it from, as `return` movements, in the transaction that voids it. The draft in its place takes stock again when it is issued: first from those same lots, whatever their expiry, but no more than the void sale took of each, since what the client kept was never on the shelf; then from what can be used.
- **An invoice without a client is paid in full in the transaction that issues it,** and stays so: `assert_sale()` refuses an issued one whose allocations are not its total. So its money goes back only while it is corrected.
- **A corrected invoice with no visit may end discarded.** When everything came back, nothing is left to invoice; `assert_void()` then takes a discarded replacement, which holds no money.
- **`vetora.needs_prescription`**: a `sale` movement of a prescription only product is refused.

Rejected: moving the stock when a product is added to the draft, as a dispense does. A dispense is an act that happened; a line in a basket is not, and every abandoned basket would be missing stock.
