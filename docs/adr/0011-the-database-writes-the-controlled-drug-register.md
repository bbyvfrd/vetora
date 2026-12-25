---
status: accepted
date: 2026-12-25
---

# The database writes the controlled drug register

Spec 0002 has the application call `record_controlled_entry(stock_movement_id, signed_by)` for each movement of a controlled product, and a deferred check that refuses a commit without the entry. Feature 6 showed the cost of that shape: every writer of a movement (a delivery, a dispense, an administration, later a count, a return, a transfer) must know whether its product is controlled and call the function, and the check only says at commit that one forgot.

We decide that **an insert trigger on `stock_movement` writes the entry** (`register_controlled_movement()`), for every movement of a controlled product, in the same statement as the lot's balance. The person who signed is the actor of the movement (IN-1). `entry_no` and `balance_after` are taken per product and location under a lock, as the spec says. This amends the `controlled_drug_entry` row of spec 0002's data model sketch, the `record_controlled_entry` row of its "Interface surface", and the way AC-12 is met: the rows are still written only by a function the practice role cannot call, they still cannot be changed or deleted, and a movement without its entry cannot exist rather than cannot commit.

`product.is_controlled` cannot change once the product was received or prescribed, and a batch that holds something cannot become a controlled product's, so a register has no gap at its start.

## Considered options

- **The function and the deferred check, as specified**: allows a signer other than the actor. Nothing needs one under OPEN-5's interim rule, and a second signature would be a new column either way.
- **A view over the movements**: no table to write, but the number and the balance would be worked out again at each reading, which an inspector cannot hold against a printed page.

## Consequences

- `vetora.not_controlled`, `vetora.already_registered` and `vetora.incomplete_register` are not raised by anything; `controlled_drug_entry.stock_movement_id` is unique.
- Features 9 and 10 register their movements with no work of their own.
- A transfer's two movements are two entries, each at its own location.
