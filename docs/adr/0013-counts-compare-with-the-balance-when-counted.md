---
status: accepted
date: 2026-12-27
---

# A stock count compares each batch with its balance at the moment it was counted

Spec 0002 ("Data model sketch", Inventory) sketches `stock_count` and `stock_count_line` with an `expected` and a `counted` quantity, frozen once the count is closed, and leaves open when `expected` is read. Feature 9's grilling (`docs/research/2026-12-27-grilling-feature-9.md`) settled how a count runs in a clinic that keeps working: it takes hours, medicines leave the shelf meanwhile, and a browser gets closed. If `expected` were read when the count opens or closes, everything dispensed in between would be written as a loss or a find.

We decide:

- **`stock_count_line.expected` is the lot's balance when `counted` is saved**, read under the lot's row lock in the same transaction, and read again whenever the count of that lot is typed again. Both are nullable while the count is open, and null together: a number typed and cleared leaves an empty line, since no row is deleted.
- **Closing writes `counted − expected` as one movement of kind `count`** for each line that differs, whatever has left the lot since, so the two never undo each other. The movement carries the count's reason, which is required when any line differs, and names its line. A close the lot's balance cannot take (more left it than was counted) is refused, and the lot is counted again.
- **`stock_count` holds `opened_by`, `opened_at`, `closed_by`, `closed_at` and `reason`** in place of `counted_at`, `counted_by` and `note`, and a partial unique index allows one open count per stock location.
- **There is no movement of kind `adjustment`.** Every correction is a `count` or a `write_off`, both with a reason (a check), so the kind keeps its place in the list and nothing writes it.
- **A `stock_transfer` may cross branches.** Its two movements each take the location of their own lot, which `apply_stock_movement()` already demands, and its own `location_id` is the source's.

## Considered options

- **Freeze the place while it is counted**: honest numbers without arithmetic, but the clinic cannot dispense from its one Store for hours.
- **Count in one sitting, in the browser only**: no open state to keep, and a lost tab loses an afternoon.
- **An adjustment typed directly on a batch**: quicker for one batch, but it hides whether the shelf was counted. A count of one line does the same and says so.
