---
status: accepted
date: 2026-12-27
---

# The daily view counts from the ledger and the deliveries

The owner's daily view (feature 17) has to come to the same numbers as the ledger, the Till and the stock movements, and no figure in it is stored. Three of them can be counted in more than one way, so this fixes how, amending spec 0002 ("Value sourcing": Value the stock):

- **Revenue is what was invoiced, not what was paid**: the `charge` and `charge_reversal` entries of a day where the practice is, at the invoice's branch. A correction takes off on the day it is made, so a day that was read once does not change. The invoice's live lines split the entry into services, medicines and products sold, and the database already holds the two sums equal.
- **Client debt is the balances above zero, added up.** A branch's part is what is not paid of those clients' invoices there. An opening debt has no branch, and what is held of a corrected invoice for the draft in its place comes off the whole: both are shown as rows of their own, so the rows always come to the total.
- **A lot costs what its latest delivery with a known cost did**, per unit, for the same product and batch number at any stock location. Spec 0002 had the latest receipt line whether its cost was known or not, which would value a whole lot at nothing after one delivery typed in without its price. A lot is rounded to a minor unit before anything is added, so the figures add up as shown. A lot no delivery has a cost for counts for nothing and is listed.
