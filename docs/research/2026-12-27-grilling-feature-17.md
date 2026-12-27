# Grilling feature 17: the owner's daily view

What the `/grill-with-docs` session of 2026-12-27 decided about feature 17. Jeff asked for the roadmap to be built without stopping for approval (2026-12-25), so each question was answered with its recommendation and logged for him to change. Its inputs were `docs/scope/scope.md`, spec 0002 ("Value sourcing"), ADR 0010, ADR 0012, ADR 0014, ADR 0021, the design system's DashboardPage and the code on `main`. What it changes in the specs is ADR 0022.

## Facts

- **An issued invoice writes one `charge` in the ledger, and a corrected one a `charge_reversal`** of the same amount on the day of the correction. The charge equals the invoice's live lines, which the database holds at commit.
- **The invoice has a branch and the payment has a branch**; the ledger entry has neither, and an opening debt belongs to no branch.
- **A line says what it charges for**: a service, a medicine dispensed or given, a product sold.
- **The Till already counts payments by `business_date`**, less the refunds of the day, for one branch.
- **What a delivery cost is on its receipt line**, for the whole line, and may be unknown. A lot moved to another place has no receipt line of its own there.
- **A branch may be switched on the computer**, and every page but this one shows that branch alone.
- **A client can owe while money of theirs is held** for the draft in the place of a corrected invoice, so unpaid invoices can come to more than the balance.

## Decisions

- **One page, Dashboard, for managers alone**, first in the rail. Everybody still lands on Today after signing in.
- **Every branch at once**, a row each and a total under them when there are several.
- **A period of its own at the top**: today, yesterday, this week, this month, the last two whole, since a payment taken after a day was closed counts in the next. It rules revenue and payments. Debt and stock are always about now, and say so.
- **Revenue is what was invoiced**, when it was issued, less what was corrected, when it was corrected: the ledger's charges and reversals of the days. Not what was paid, which is beside it.
- **Three lines**: Services, Medicines (dispensed or given at a visit), Products (sold without a prescription). A medicine sold without a prescription is under Products.
- **Payments are the Till's**: by the day they count in, less refunds, by cash, card and transfer.
- **Client debt** is the balances of the clients who owe, added up. By branch it is their unpaid invoices there; the debts brought from before vetora have a row of their own, and so has what is held of theirs for a correction. A client who paid ahead takes nothing off what others owe.
- **Stock value** is what everything on the shelves cost: a lot's quantity at the unit cost of the latest delivery of that product and batch number, at any branch, whose cost is known. Expired stock is in it until it is written off, and named beside it. A batch whose cost nobody knows counts for nothing and is listed.
- **Expiring soon** is the Stock page's 90 days, at every branch, with what has expired and is still on the shelf first.
- **What is behind a figure**: the revenue opens the invoices and corrections it is made of; debt leads to Clients, payments to the Till, stock to Stock.

## Left out, and why

- **Comparisons with an earlier period and charts**: half a day against a whole one misleads, and there is no history yet. The design system's example has both, for later.
- **Profit**: what was sold has no cost on its line yet.
- **Other dates than the four periods**, export and printing.
- **Visits, new clients, no shows, revenue by vet**: not asked for in the scope.

## Tickets

1. **The daily view**: the figures by branch and the batches that need attention.
2. **The invoices behind the revenue.**
