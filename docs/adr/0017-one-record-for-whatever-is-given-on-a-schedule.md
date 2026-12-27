---
status: accepted
date: 2026-12-27
---

# One record for whatever is given on a schedule, and one due item that follows the latest

Spec 0002 sketched Preventive Care as protocols, a `vaccination_record` tied to the administration that gave it, and a `due_item`. Taken literally, a deworming has a due date but no record, an animal vaccinated at its former clinic cannot be entered at all, and nothing says which of two due dates holds.

So, amending spec 0002 ("Preventive Care"):

- **`vaccination_record` is `preventive_record`**, the record of a vaccine, a deworming or a parasite treatment, told apart by its protocol's `kind`. A Vaccination (`VaccinationRecord`, docs/domain.md §7.3) is one whose protocol is a vaccine. The certificate column waits for feature 14.
- **What was given elsewhere is a record too.** `administration_id`, its `encounter_id` and its `product_id` are all there, for something given at a visit of this clinic, or all empty, with the product and the batch as the passport has them. A clinic starts with animals somebody else vaccinated, and a due list without them would be wrong from the first day.
- **A record is set once**: `removed_at` and `removed_by` take off one entered by mistake. What was given, its stock and its charge stay as they are.
- **A protocol says how long until the next one**: `interval_days`, and while the animal is younger than `young_until_weeks`, `young_interval_days`. It replaces the sketch's `first_dose_age_weeks`, `booster_rule` and `product_id`. The rule of the published guidelines is by age (repeat every few weeks until sixteen weeks, then a booster), so it needs no count of doses. The date it gives is a proposal: the vet's date is what is stored (`next_due_on`), or none.
- **At most one open `due_item` for an animal and a protocol**, held by a partial unique index, and it follows the latest record that stands: a newer record closes it as `done` and opens the next one; a record taken off cancels its own (`cancelled`, a status the sketch lacks) and brings back the one before it. The animal's row is locked while this is worked out.
- **A recheck** is a `due_item` with no protocol, which names the visit that asked for it instead of a record, and says what for (`reason`), at most one open for a visit. It is a plan and not part of the visit's record, so it can be set and changed once the visit is completed. So the sketch's `kind` goes: the protocol's says the rest.
- **`booked` names the appointment** (`appointment_id`), and is read through it: once the appointment is cancelled, missed, let pass with nobody seen, or over without a new record, the item is due again, and a recheck whose appointment is over is done. Nobody has to remember to put it back. The Schedule's live topic tells of the changes of either. An item booked for an appointment that stands is not booked again.
- **Who takes a record off**: what was given at a visit, whoever may give; what was given elsewhere, whoever keeps the due list, who also writes it down from the passport.
- **The due list looks back three months, or a year.** An item overdue for longer stays on the animal's page, so the list stays one somebody can work through.

Rejected: due dates worked out as they are read, with no `due_item` rows. The front desk's work on an item, called, declined, booked, has to be kept somewhere, and that is the row.
