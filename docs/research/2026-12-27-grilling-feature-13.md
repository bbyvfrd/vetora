# Grilling feature 13: vaccinations and due list

What the `/grill-with-docs` session of 2026-12-27 decided about feature 13. Jeff asked for the roadmap to be built without stopping for approval (2026-12-25), so each question was answered with its recommendation and logged for him to change. Its inputs were `docs/domain.md` (§2.5, §6, §7.3, PT-1, PT-3, PT-4, OPEN-9, OPEN-11), spec 0002 (Preventive Care), ADR 0001, the code on `main`, and the two guidelines below. What it changes in spec 0002 is ADR 0017.

## Facts

- **Vaccines.** The WSAVA guidelines of 2024 give the core vaccines (dogs: distemper, hepatitis, parvovirus; cats: panleukopenia, herpesvirus, calicivirus) every two to four weeks until the animal is sixteen weeks old, then again at 26 weeks or later. In adults the core live vaccines are not to be given more often than needed, their protection lasting years; most other vaccines last about a year. Rabies is core where it is endemic, as it is in Azerbaijan ([WSAVA 2024](https://wsava.org/wp-content/uploads/2024/05/2024-Guidelines-for-the-Vaccination-of-Dogs-and-Cats.pdf), [WOAH on Azerbaijan](https://rr-europe.woah.org/en/news/azerbaijans-experience-in-fighting-rabies-large-scale-vaccination-of-animals/)).
- **Worms.** ESCCAP gives at least four treatments a year for adult dogs and cats; the young more often, monthly until six months of age once weaned ([ESCCAP MG1](https://www.esccap.org/uploads/docs/uoayqf2a_0461_ESCCAP_MG1__English_20210518.pdf)).
- **Not found**: an Azerbaijani rule on how often rabies is repeated, and one interval for fleas and ticks, which each product's label sets. The seeds say 365 and 30 days, and the design partner's vet checks them.

## Decisions

- **A protocol** is what is repeated, for one species: a kind (vaccine, deworming, fleas and ticks), a name in the three languages, how many days until the next, and for young animals a shorter interval until an age. Dogs and cats start with four each; a manager or a vet changes them and adds others. Other species start with none (OPEN-11).
- **A vaccination is recorded as it is given.** The form of Given in the room asks, for a drug, whether it counts toward a protocol of the animal's species, and proposes the next date. One act writes the dose, the stock, the charge, the record and the next due date. The choice made last time for the same product is proposed the next time, so nobody has to mark products as vaccines first.
- **One product, one protocol.** A combined vaccine is a protocol with a combined name.
- **The next date is the vet's.** The protocol proposes it, and it can be changed or left out.
- **What was given elsewhere** is typed from the passport: what, when, the product and batch if known, the next date. The front desk does that too.
- **The patient's page** gets a view of its own: what is due, and what was given, the newest first.
- **The due list** is a page of the rail for whoever keeps the Schedule: what is overdue or due in the next 30 days, by date, each with the animal, its owner and the owner's phone, which can be copied. An item is marked as contacted, with a note; booked, by booking the appointment from it; declined; or done.
- **A recheck** is asked for by whoever writes the visit, with a date and a note, on the visit's page, also after it is completed: it is a plan and not part of the record.
- **An animal that died** leaves the list; a rehomed one shows its owner now.

## Left out, and why

- **Messages to clients**: OPEN-9 is open. A link that opens WhatsApp would put a phone number in an address of somebody else's site, so the number is copied.
- **The certificate**, with feature 14.
- **Tablets handed over to give at home** are not counted as given by themselves: they are added by hand, as something given elsewhere.
- **Several protocols for one injection.**

## Tickets

1. **A vaccination recorded as it is given**: the protocols, the record, the next due date, the patient's view.
2. **What was given elsewhere, and the protocols' page.**
3. **The due list and rechecks.**
