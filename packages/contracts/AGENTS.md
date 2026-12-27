# packages/contracts

## Overview

`@vetora/contracts`: the zod schemas every API route is declared with, the five staff roles and the permission matrix both apps read, and the `paths`, `components`, and `operations` types generated from the API's OpenAPI document (spec 0001, "Contracts"; spec #18). The API imports the schemas; both apps import the types.

## Key files

| File | Owns |
|---|---|
| `src/index.ts` | The public surface: each schema module and the generated types |
| `src/health.ts` | `HealthResponse`, the schema behind `GET /api/health` |
| `src/staff.ts` | `STAFF_ROLES` and `StaffRole` (the five), `joinRoles()` and `parseRoles()` (a membership's roles to and from Better Auth's comma joined `control.member.role`, in the order of the five) with `orderRoles()`, `permissions` (spec #18's matrix, with #41's and #54's additions: each action and the roles that may perform it) and `can(roles, action)`; the API's route checks (#21) and the web app's hiding both read it, and the API's platform tables re-export the roles and the three helpers, tagged for the modules. `staff.test.ts` writes the spec's table out per role |
| `src/auth.ts`, `src/me.ts` | `SignInRequest` and `SessionResponse` (of the Better Auth routes the allowlist declares), `Me`, `LanguageUpdate` and `Language` (`GET /api/me`, `PUT /api/me/language`) |
| `src/practice.ts` | What every practice route shares: `PracticePath` (`/api/p/{practiceId}/…`) and `PracticeHeaders` with `LOCATION_HEADER` (`vetora-location`); `VersionTag` with `versionTag()` and `versionOfTag()`, a version to and from its entity tag (`"3"`), which a visit's, an invoice's and a prescription's changes carry in `If-Match`; `Period`, two days read at once, at most 366 (`isPeriod()`) |
| `src/phone.ts` | `normalisePhone()`, the one function that reads a typed phone number to E.164 with Azerbaijan as the default region (libphonenumber-js, this package's only dependency besides zod), and the `Phone` schema it backs |
| `src/patients.ts`, `src/clients.ts` | #21's routes: `SpeciesList`, `BreedCreate` and `Breed`; `PhoneLookup` and `PhoneLookupResult`; `Registration` (an existing or a `NewClient`, an existing or a `NewPatient`) and `Registered`. The web app's New visit form validates with the same schemas |
| `src/visits.ts` | #22's routes: `Visit`, `VisitNote` (the six sections), `VisitStarted`, `VisitVersion`, `VisitsToday` (each visit with its `InvoiceState`, #25); `VisitChangeHeaders` with `If-Match`; `Visit.owner.balance`, the client's balance (#26) |
| `src/invoices.ts` | #25's routes: `Services` (the price list), `InvoicePath`, `InvoiceLinePath`, `NewInvoice` (the draft with its first line), `NewLine`, `LineQuantity`, `Discount`, `DiscountChange`, `InvoiceCorrection` (#63) and `GivenDiscount` (#60), `Invoice` (its live lines, Total, Paid and the remainder), `VisitInvoice`, `InvoiceClient` (#76), `InvoiceChangeHeaders`, `InvoiceState` (none, draft, unpaid, partly paid, paid), `ClientBalance` (#26); `MinorUnits` and `Currency`, money on the wire as whole minor units (IN-4) |
| `src/products.ts`, `src/prescriptions.ts` | #43's routes: `Products` (each drug, consumable and retail product with its `StockUnit`); `NewPrescription` (the draft with its first line), `NewPrescriptionLine`, `LineDirections`, `PrescriptionCancel`, `Prescription`, `VisitPrescriptions`; `STOCK_UNITS` and `FREQUENCIES`, which the API's tables check too; `suggestedQuantity()`, the one place a line's quantity is worked out |
| `src/dose.ts`, `src/medicine-routes.ts` | The dose calculator (#44): `calculateDose()` with `offeredDose()`, the one place a dose is worked out, which the form shows and the API saves; `doseRefusal()`, `usualDoseFor()`, `isOldWeight()`, `isAboveMax()`; `DoseBasis` (what `GET …/visits/{visitId}/dose-basis` answers), `DosePerKg`, `NewDoseCalculation`, `DoseCalculation`; `SUBSTANCE_UNITS`; `MEDICINE_ROUTES` |
| `src/administrations.ts` | #46's routes: `AdministrationPath`, `NewAdministration`, `Administration`, `VisitAdministrations`; `takenForDose()`, the one place what a dose takes from stock is worked out |
| `src/controlled-drugs.ts` | #56's routes: `ControlledDrugs`, `ControlledDrugPath`, `DrugRegister` and its `RegisterEntry`; `STOCK_MOVEMENT_KINDS`, which the API's tables check too |
| `src/payments.ts`, `src/allocations.ts` | Take payment (#26, #61): `PaymentPath` (a payment of an invoice), `PAYMENT_METHODS` (cash, card, transfer), `NewPayment` (the amount in minor units, the cash received, what the client owed as it was read), `ClientPath`, `ClientDebt`; `allocatePayment()`, `splitRefund()` (#63) and `owedInAll()`, the one place what a payment settles is worked out, which the dialog shows and the API writes |
| `src/accounts.ts` | #62's routes: `ClientSearch` and `ClientsFound` (by name or phone, or who owes when blank), `ClientAccount` with its `AccountEntry` rows, `ClientPaymentPath`, `FiscalReceipt`, `NewFiscalReceipt`; #63's `RefundPath` and `NewRefund` |
| `src/till.ts` | #64's routes: `Till` (a day's payments, its totals by method, its close, the days still open), `TillQuery`, `DayClosePath` and `NewDayClose` |
| `src/stock.ts`, `src/receiving.ts` | #69's and #70's routes: `Stock`, `ProductStock`, `stockNeeds()` and `isExpiring()`, the one place low and expiring are decided; `NewDelivery`, `DeliveryPath` and `DELIVERY_LINE_REFUSALS` |
| `src/sales.ts` | #76's and #77's routes: `SaleProducts`, `SalesQuery` and `Sales` (a day's), `InvoicePayments`, `InvoiceRefundPath`; a sale itself is an `Invoice` with no visit |
| `src/stock-control.ts` | #71's and #72's routes: `StockPlaces`, `NewWriteOff`, `NewTransfer`, `StockCount`, `StockCountClose`; `countDifference()`, what was counted less what was there |
| `src/schedule.ts`, `src/arrivals.ts`, `src/live.ts` | #80's and #81's routes: `ScheduleSetup`, `AppointmentPlan`, `Appointment` and `isExpected()`; `NewArrival`, `Queue` and `StartVisit`, the three ways a visit starts; `LiveTopic`, what the events stream names |
| `src/patient-record.ts` | #84's and #85's routes: `PatientSearch`, `PatientRecord`, everything on a patient's page, its problems and alerts, and what is corrected of a patient (`PatientDetails`, `PatientLife`, `NewOwner`) and of a client (`ClientRecord`, `ClientDetails`) |
| `src/visit-parts.ts` | What the visit's schemas share, in a file of its own so none imports in a circle: `VisitPath`, `StaffName`, `ClientName` |
| `src/visit-record.ts`, `src/files.ts` | #86's and #87's: a visit's diagnoses (`NewDiagnosis`) and amendments (`NewAmendment`; `amendedNote()` in `visits.ts` is what a completed note reads as now); `PatientFile`, `NewFile`, `FileLink`, the types and the size a file may have |
| `src/preventive.ts` | #91's to #93's routes: `PatientPreventive` with its `PreventiveRecord` rows and `Protocol`s, `ScheduledGiving`; `proposedNextDate()`, the one place the next date is worked out (PT-3); `DueItem`, `DueList`, what is said of one (`DueMark`), and a visit's recheck (#93) |
| `src/documents.ts` | #96's to #98's: `DocumentContents`, what each of the five documents says, `DocumentRequest`, `IssuedDocument`, and `RenderRequest` with `DOCUMENT_TEMPLATE_VERSION`, what the API and the renderer say to each other |
| `src/lock.ts`, `src/settings.ts`, `src/price-list.ts` | #101's to #106's routes: what a person does with their own login, the clinic's details with its logo and branches, and the price list as its manager keeps it |
| `src/dashboard.ts` | #114's and #115's routes: `Dashboard` (each branch's figures, the debt, `ShelfBatch`es), `RevenueEntries` |
| `src/imports.ts`, `src/folded.ts` | #109's to #111's routes: a list's fields and rows, `ClientListPreview`, `DebtListPreview` with their problems (`leavesOut()`), `Imports`; `folded()`, the text two lists are matched by |
| `src/observations.ts` | #23's routes: `NewObservation`, `Observation`, `Observations`, `LastWeight` with `LastWeightQuery` (`excludingVisit`, which the visit page names), `ObservationPath` (`PatientPath` is in `patients.ts`); `OBSERVATION_KINDS` (the table's six) and `VITAL_KINDS` (the visit page's four); `VITAL_SIGNS`, each vital sign's unit and plausible range, defined once for the API to refuse and the web app to check; `actionOfReading()`, the matrix action a kind needs (weight `recordWeight`, the rest `recordVitalSignsAndNote`) |
| `openapi.json` | The API's published document, written by `pnpm openapi`; committed, and CI diffs it |
| `src/generated/api.ts` | Generated from `openapi.json` by openapi-typescript; committed, never edited by hand |

## Commands

```bash
pnpm openapi                               # at the root: builds the API, writes openapi.json, then runs generate here
pnpm --filter @vetora/contracts generate   # only the openapi-typescript step
pnpm --filter @vetora/contracts build      # tsc -p tsconfig.build.json to dist/ (tests left out), which is what the apps import
pnpm exec vitest run --project @vetora/contracts   # at the root; pnpm test runs every workspace
```

## Conventions

- One file per route or concept under `src/` (`me.ts`, `clients.ts`), each schema exported from `src/index.ts` as the zod value and its inferred type under the same name (`export const HealthResponse = z.object(...)`, `export type HealthResponse = z.infer<typeof HealthResponse>`).
- A JSDoc comment on each field describes the wire value; it reaches the OpenAPI document. zod's own formats (`z.iso.datetime()`, `z.url()`) are preferred to regexes.
- Consumers see `dist/` only (`exports` in `package.json`), so a change reaches the apps after `build`; Turborepo runs it before their `build` and `typecheck`.
- `package.json` says `"sideEffects": false`, so the web app's bundler leaves out the schema modules a chunk does not use: a page that reads only `can()` does not carry libphonenumber-js. A module here keeps that true: no top level work but declaring schemas and constants.
- Tests sit beside the code as `*.test.ts` (`src/health.test.ts` checks the schema) and run with `pnpm test` at the root; `tsconfig.json` typechecks them and `tsconfig.build.json` keeps them out of `dist/`.

## Gotchas

- openapi-typescript 7 declares a `typescript ^5` peer and warns on 6, then generates fine; TypeScript 7 is not supported yet, which is why the pnpm catalog pins 6.

_Drafted from the repo on 2026-10-22, worth a quick human pass; edit freely._
