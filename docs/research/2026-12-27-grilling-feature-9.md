# Grilling feature 9: stock receiving and counts

What the `/grill-with-docs` session of 2026-12-27 decided about feature 9. Jeff asked for the roadmap to be built without stopping for approval (2026-12-25), so each question was answered with its recommendation and logged for him to change. Its inputs were `docs/domain.md` (§7.3, RX-1 to RX-4, IN-1, IN-5), spec 0002 (Inventory, "Value sourcing", "State machines"), ADRs 0010 and 0011, and the feature 6 and 7 code on `main`. What it changes in spec 0002 is ADR 0013.

## Decisions

- **One Stock page** for a branch: every product with what can be used of it, its minimum and its nearest expiry. Filters show what is running low and what is expiring; a search finds a product in any of the three languages. A product opens its own page with its batches and every movement: when, what kind, how much, which batch, who, and why.
- **Running low** is what can be used now (active, not expired) at the branch being below the product's minimum. A product with no minimum is never low, one with a minimum and nothing on the shelf is out of stock. **Expiring** is a batch with stock whose last day is within 90 days; one past its day is Expired and stays listed until it is written off.
- **Who**: managers, assistants and veterinarians receive, move, write off and count (`keepStock`); these are also the people who may hold controlled drugs, so no action needs a second rule. Receptionists read the page. Groomers see none of it.
- **Receive stock** is a page: the supplier and the document's number, both optional, since a clinic's first stock has neither, the place, and lines of product, batch number, expiry date, quantity in stock units, and what the line cost, optional. The pack size is shown beside the quantity. All of a delivery is saved, or none. The same document of a supplier is refused the second time, a batch already at that place is topped up, and one with another expiry date is refused by line.
- **A mistake in a delivery** is not edited: it is written off or counted, with its reason, as every movement is.
- **Write off** takes a quantity out of one batch with a reason (expired, broken, lost). **Move** takes a quantity to another place, in this branch or another. Both also enter the controlled drug register, which already takes any movement (ADR 0011).
- **Places** are added and renamed on the Stock page; every branch has a Store, and a branch without one is given it here. A place is not deleted; closing one waits for feature 15.
- **A count** is of one place and is saved as it goes, so it survives a closed browser and can take a day. Each batch's difference is worked out against what the system held at the moment it was counted, so a dispense during the count is not taken for a loss. Finishing it writes the differences, all with one reason that is asked when there are any. A batch nobody counted stays as it was, and the dialog says how many there are.
- **One open count per place.** Two people can count it together; the last number typed for a batch stands.

## Left out, and why

- **Purchase orders and supplier records**: nothing in the pilot asks for them. The supplier stays a name on the delivery.
- **Setting a batch aside** (quarantine): the column exists and is respected everywhere, but the switch waits until a clinic asks.
- **Returns from a client, and to a supplier**: a return to a supplier is a write off with that reason; a client's return belongs with counter sales (feature 10).
- **Editing products and minimums**: feature 15's product screen. Until then `load-products` sets them.
- **Stock value**: feature 17, from the receipt lines' costs.

## Tickets

1. **See the stock**: the page, what is low, what expires, a product's batches and movements.
2. **Receive a delivery** on screen.
3. **Move and write off**, and add a place.
4. **Count a place.**
