---
status: accepted
date: 2026-12-27
---

# The database writes an amendment's earlier text, and a file can be taken off

Spec 0002 sketched the chart's tables before anything wrote them. Building them showed five places where the sketch would let the record say something untrue, or leave a mistake with no way back.

So, amending spec 0002 ("Patient", "Clinical Record", "Documents and files"):

- **`encounter_amendment.prior_text` is written by the database.** The trigger `check_amendment()` locks the visit, refuses one that is not finalised (`vetora.not_finalised`, VT026), sets `prior_text` to what the section says at that moment, and holds the author to be the acting veterinarian. An earlier text sent by a screen could be a wrong one, and it is what a court would read (CR-1). A screen sends the text it showed only so that the API can refuse an amendment of something that has changed since. The sections are named as the API names the note's (`reasonForVisit`), with `other` for an addition that belongs to none, not as the columns are.
- **`encounter_diagnosis` is taken off by `removed_at`**, set once, as an invoice line is: the practice role deletes nothing. `lock_parent()` freezes the rows with their visit.
- **`file` is set once, not append only**: `removed_at` and `removed_by`. A consent scanned onto the wrong animal is a breach for as long as it shows. The row and the bytes stay; every list leaves it out. It names a patient, and may name one of that patient's visits, held by the key on both; the client and the appointment of the sketch, and the kinds a letterhead and an import need, wait for the feature that uses them.
- **An ownership may end on the day it began** (`valid_to >= valid_from`). An animal registered to the wrong client this morning is given to the right one this morning; the empty period says that it was a mistake. What is booked for the animal and who waits with it go to the new owner in the same request, since the visit that follows is theirs to pay; visits and invoices keep the client they were for.
- **Nobody dies before they are born** (`patient_life_check`), and nobody books, checks in or sees an animal whose death is recorded (PT-4). A booking it had stays on the Schedule until somebody cancels it, because the owner may have to be told.
- **`patient_problem` and `encounter_diagnosis` name visits of their own patient**, by the key on the visit and the patient together. A resolved problem names when, and an open one does not.

Files go through the API and not straight from the browser to the storage: the API reads the first bytes, so a page or a script with a PDF's name is refused, and the storage needs no rule for other origins. Reading goes straight to the storage, by a link signed for five minutes. The key is the practice's id and the file's id; the file's own name, which may be a person's, is in the row and never in an address.

Rejected: amending by a second visit row that points at the first. Every reader of a visit would have to follow the chain, and the readings and diagnoses hang on the first.
