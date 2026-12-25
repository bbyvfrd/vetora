# Grilling feature 8: payments and client debt

What the `/grill-with-docs` session of 2026-12-25 decided about feature 8. Jeff asked for the roadmap to be built without stopping for approval (2026-12-25), so each question was answered with its recommendation and logged for him to change. Its inputs were `docs/domain.md` (§4.2, §4.3, §7.3, BL-1 to BL-7, OPEN-7), spec 0002 (Billing and Payments, "Value sourcing"), and the feature 5 and 6 code on `main`. What it changes in spec 0002 is ADR 0012.

## Decisions

- **One payment, several invoices.** Take payment on a visit covers that visit's invoice first, then the client's other issued invoices, oldest first. The dialog offers the visit's remainder and, when the client owes more, one press fills in the whole debt.
- **More than is owed stays as a Prepayment.** It is no longer refused; the dialog says before it is recorded how much will stay. The next invoice issued to that client takes it by itself, oldest payment first.
- **Cash received and change.** For cash the dialog asks what the client handed over and shows the change. What was received is kept on the payment, since the receipt prints it (feature 14).
- **Bank transfer** is a third method. It is recorded when the clinic sees the money.
- **A discount** is a percentage or an amount, on one line or on the whole invoice, on a draft only, always with a reason. Whoever may invoice may give one (spec 0002). A discount on the whole invoice replaces those of its lines and is worked out again when a line changes. A price is never edited.
- **The client's page** shows the balance, what is unpaid, the payments and the whole ledger with the balance after each entry; a payment can be taken there with no visit. The **Clients** page finds a client by name or phone, and lists those who owe before anything is typed.
- **The fiscal receipt number** is typed from the clinic's own cash register, with the payment or later. One current number per payment; a correction is a new row and the old one stays (BL-4).
- **A payment is undone by a Refund**, a negative payment that names the payment it gives back, whole or in part, with a reason. It takes what was not yet used first, then releases what was paid of invoices, newest first, so the client owes that again. A payment typed wrong is undone the same way and entered again. Managers and receptionists only.
- **An issued invoice is corrected, never edited.** Correct invoice voids it with a reason and opens a draft with the same lines in its place. What was paid of it goes back to the client and settles the new invoice when that is issued. A medicine's line goes with it and still cannot be removed, since the stock has left; it can be discounted.
- **Close the day** at a branch: cash, card and transfer totals, the cash counted, the difference and a note. A closed day takes no more payments; what is taken after it counts in the next day, so the desk never has to refuse money. A day can be closed later, but not before it comes. Managers and receptionists only.

## Left out, and why

- **Due dates and overdue**: for clients who pay by transfer on terms. The pilot is a cash clinic; the column can be added when one asks.
- **Write off**: a debt forgiven is an invoice corrected with a discount and its reason.
- **Old debts from paper**: feature 16's import brings them in as opening balances.
- **The change kept in the till overnight**: the cash is counted without it.
- **Whether the law asks for a receipt on a refund, and how**, is OPEN-7, for the accountant. The number can be recorded for a refund too.

## Tickets

1. **A discount on a line or the whole invoice.**
2. **One payment settles several invoices**, with prepayment, transfer, cash received and change.
3. **The client's page and the fiscal receipt number.**
4. **Refund a payment, correct an issued invoice.**
5. **Close the day.**
