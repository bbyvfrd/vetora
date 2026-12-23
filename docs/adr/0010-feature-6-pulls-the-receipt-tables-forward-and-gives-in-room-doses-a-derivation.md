---
status: accepted
date: 2026-10-29
---

# Feature 6 pulls the receipt tables forward and gives in-room doses a derivation

Spec 0002's build plan puts `goods_receipt` and `goods_receipt_line` in slice 4 (stock receiving and counts), and its `dose_calculation` row hangs a derivation off a `prescription_line` alone. Feature 6, the first of slice 2, was grilled on 2026-10-27 to 2026-10-29 (`docs/research/2026-10-27-grilling-feature-6.md`) and found both rows in its way. Stock has to be on the shelf before anyone dispenses, and the spec lets a lot's balance move only through a movement, whose receipt kind must reference a receipt line. A medicine given in the consult room is worked out from the weight exactly as a take-home dose is, yet its administration (ADR 0001) has no line to hang a calculation on.

We decide:

- **`goods_receipt` and `goods_receipt_line` are built in slice 2**, by feature 6's first ticket, written by a `receive-stock` operator command from a file until feature 9 puts the receiving screen, the counts, the transfers and the low and expiring lists on them. Their design is unchanged. This amends the slice 2 and slice 4 lines of spec 0002's build plan.
- **`dose_calculation` gains `administration_id? → administration`**, nullable, with a check that exactly one of `prescription_line_id` and `administration_id` is set, so `prescription_line_id` is nullable too. The trigger's rule, a weight observation of the same patient with its value snapshotted, is unchanged. This amends the `dose_calculation` row of spec 0002's data model sketch: a nullable column added before the slice ships, nothing dropped or retyped (AC-1).

Writing the spec (issue #41) found two more columns the sketch lacks, agreed on 2026-12-23:

- **`prescription_line` gains `removed_at?`**, set once while the prescription is a draft, as `invoice_line` has. A vet removes a line before issuing, no row is ever deleted, and an append only `dose_calculation` may already reference the line. This amends the `prescription_line` row.
- **`administration` gains `dose_amount numeric?`**, in stock units, beside `quantity`, which is what left the lot. Part of an ampoule given takes the whole one from stock, so without it a dose typed by hand, or changed after the calculation, is lost. This amends the `administration` row.

## Considered options

- **An adjustment movement for a hand entered lot**: needs no slice 4 table, but it calls a delivery a correction, carries no cost (the owner daily view values a lot from its receipt lines), and feature 9 would replace it within the pilot.
- **In-room medicines as prescription lines that an administration resolves**, mirroring the ward's order and administration: one document of everything the vet ordered today, but Issue prescription freezes its lines while the exam is still going, so an injection given before the take-home part is written would need a second prescription, and the printed prescription would have to leave the in-room lines out.
- **No derivation for an in-room dose**: the vet types the amount; the simplest, and against RX-5, which makes a dose a derivation wherever it is worked out.

## Consequences

- Feature 9 still builds `stock_count`, `stock_count_line` and `stock_transfer`, and puts its receiving screen on the two tables feature 6 leaves it.
- The deferred check on `administration` (one movement and one invoice line by commit) is written by feature 6's fourth ticket; spec 0002's slice 2 line already assigns `administration` to this slice.
- `docs/scope/scope.md` names the moved work under features 6, 9 and 15, and the gate feature 7 lifts.
