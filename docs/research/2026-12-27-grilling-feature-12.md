# Grilling feature 12: patient chart

What the `/grill-with-docs` session of 2026-12-27 decided about feature 12. Jeff asked for the roadmap to be built without stopping for approval (2026-12-25), so each question was answered with its recommendation and logged for him to change. Its inputs were `docs/domain.md` (§6.5, §7.3, CR-1, CR-5, CR-6, PT-1, PT-2, PT-4), spec 0002 (Patient, Clinical Record, Documents and files), spec 0001 (File storage, API conventions), ADR 0008, the design system's RecordPage and PatientHeader, and the code on `main`. What it changes in spec 0002 is ADR 0016.

## Decisions

- **Patients** is a page of its own beside Clients: a word finds an animal by its name, its microchip, or its owner's name or phone. Before anything is typed it lists the patients seen last. Animals that died are found too, and say so.
- **One page per animal**, the design system's RecordPage: the header with its alerts and owner, then the views Overview, Visits and Files. The overview holds the problem list, the weights as a line, the newest visits, what is booked, the owner, and the animal's details. A patient's owners over time are listed with their dates, so a rehomed animal keeps its history (PT-1).
- **The problem list** is the patient's (CR-6). An assistant or a vet adds a problem from the page or from a visit, which it then names; resolves it, at a visit or not; and opens it again. The visit page shows the same list.
- **An alert** has a kind (allergy, behaviour, contagious, other) and a short text. Every role that registers clients sets and clears them: whoever is bitten first writes it. It is shown wherever the patient is handled: the patient's page, the visit, the Queue, the appointment. A changed alert is a cleared one and a new one.
- **A visit's diagnoses** are rows beside the note's Diagnosis text, each preliminary or final, and one can go on the problem list as it is written. They freeze with the visit.
- **An amendment** changes what a completed visit says without changing the visit (CR-1). A vet picks the section, writes the new text, and says why. The note then shows the new text, and under the note each amendment keeps its author, time, reason and the earlier text. Any vet may, not only the one who completed it: people leave. Something that belongs to no section is an addition to the note.
- **Files** are photos, lab results, signed consents and other papers, as PDF, JPEG, PNG or WebP, up to 20 MB each, attached to the patient or to one of its visits. The API takes the bytes, looks at what they are, and stores them; the browser reads them by a link that lasts five minutes. A file on the wrong animal is taken off, which hides it and says by whom.
- **The animal is kept current** from its page: its details, a new owner from today, and its death with the date. Death is a status: nothing is lost, it can be taken back, and the pickers stop offering the animal.
- **A client's page** lists their animals, and their name, phone and language can be corrected there.

## Left out, and why

- **Diagnosis codes** (VeNom, SNOMED): no clinic here asked for them, and the column waits.
- **The animal's photo in the header**, which needs a crop and a thumbnail.
- **Archiving a patient**, a client's second phone, e-mail and address, and an authorised person beside the owner.
- **A groomer's view of alerts**, with feature 23.
- **Cancelling what is booked when an animal dies**: the page shows it and the front desk decides.

## Tickets

1. **Find an animal and read its page**: Patients, the page, visits, weights, the problem list, alerts.
2. **Keep the animal and its owner current**: details, a new owner, death, the client's page.
3. **Diagnoses and amendments** on the visit.
4. **Files.**
