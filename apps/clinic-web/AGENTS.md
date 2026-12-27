# apps/clinic-web

## Overview

The web app for clinic staff: React 19 on Vite 8, rendered in the browser and served from the same origin as the API (`/api`). Routes are files under `src/routes/`, server state goes through TanStack Query, the API is called through the typed client from `@vetora/contracts`, and every piece of screen text comes from `@vetora/i18n`. The design system comes from `@vetora/ui` (ADR 0003): its stylesheet is imported once in `src/main.tsx` and the app has no stylesheet of its own; the frame of every screen is the design system's shell (ticket #12), and its formatters are the display layer for every date, number, amount and count (`docs/design.md`, "Formatters"). A component fix is made in `packages/ui` and synced up to the artifact; a token, word or icon change is made in the artifact and re-copied (ADR 0005).

## Stack

- React 19, Vite 8 with `@vitejs/plugin-react`, TypeScript project references (`tsc -b`, `erasableSyntaxOnly`)
- TanStack Router 1 (file routes; `@tanstack/router-plugin` writes `src/routeTree.gen.ts`) and TanStack Query 5
- `openapi-fetch` over the generated `paths` type; i18next 26 with react-i18next 17; `@sentry/react` 11 and `@sentry/vite-plugin`
- React Hook Form 7 with `@hookform/resolvers`' `zodResolver` over the contracts' schemas (zod from the pnpm catalog)
- Static files behind nginx 1.29 in the image (`Dockerfile`, `docker/`), rolled out with Kamal (`config/deploy.yml` and a destination file per environment)

## Key files

Each file's own comments say what it owns and why; this index finds the file.

| File | Owns |
|---|---|
| `src/main.tsx` | Mounts the app: the query client, the router, i18n, error reporting |
| `src/router.ts` | The route tree, and the one place a 401 ends the session |
| `src/session.ts` | `meQuery` (`/api/me`), `signIn()`, `signOut()`, the remembered clinic code |
| `src/routes/` | The file routes: `__root.tsx`, `_app.tsx` (the signed in shell, the rail's `places`), the pages behind it in `_app/`; outside it `sign-in.tsx`, `locked.tsx` and what a login must do first, each guarded by `session-guard.ts` |
| `src/pages/` | The page of each route, its test beside it |
| `src/app.test.tsx` | The shell's DOM test: the real route tree, axe |
| `src/test-support.tsx`, `src/test-setup.ts` | The DOM tests' helpers; the browser parts jsdom lacks |
| `src/api/client.ts` | `api`, the typed client on the page's origin |
| `src/api/practice.ts`, `src/ids.ts` | `practiceParams(me)`, the practice id and location header every practice request sends, and which branch this computer is at; `uuidv7()`, a create's ids |
| `src/api/` | The queries pages share, a file per subject: `visits.ts`, `schedule.ts`, `observations.ts`, … |
| `src/live.ts` | `useLiveUpdates()`: a page's queries are asked again when the API says their topic changed |
| `src/pages/InvoiceCard.tsx`, `PrescriptionCard.tsx` and the other `*Card.tsx` | A record page's cards, each reading through `src/api/`; changes go one at a time (`changes.tsx`), an invoice's in `invoice-changes.ts`, for a sale too; Dispense and Give share `medicine-act.tsx` |
| `src/pages/registration-fields.tsx` | A client's and a patient's fields, for every form |
| `src/pages/date-field.tsx` | `DateField`, a form's date: text that is not a day is refused, not dropped |
| `src/drafts.ts` | The draft note's copy on this computer (IndexedDB, keyed by person and visit, deleted at sign out); `useNote` in `src/pages/VisitPage.tsx` owns the save rhythm over it |
| `src/time.ts`, `src/names.ts`, `src/units.ts` | The time zone boundary: `wallClock()` and `practiceToday()` in `me.practice.timeZone`; names; stock units |
| `src/idle-lock.ts` | When a computer left alone locks (ADR 0019) |
| `src/lists/` | A clinic's Excel or CSV read, columns known by heading (ADR 0021) |
| `src/i18n.ts`, `src/i18next.d.ts` | i18next and the per browser language; the typed translation keys |
| `src/sentry.ts` | Sentry from `/config.json`, every option off |
| `src/assets/`, `index.html`, `public/` | The logos, the favicon set and the manifest from the artifact; `public/config.json`, the local runtime config |
| `vite.config.ts` | The router plugin, the dev port and `/api` proxy from the root `.env`, source maps in CI, the `test` block |
| `docker/` | nginx (`/up`, caching, 404 for `.map`, `index.html` for every route) and `/config.json` written at container start |

## Commands

```bash
pnpm --filter @vetora/clinic-web dev        # Vite on this checkout's web port (5173 in the main folder, pnpm local:status); the API must run too (pnpm dev at the root starts both)
pnpm --filter @vetora/clinic-web build      # tsc -b, then vite build to dist/
pnpm --filter @vetora/clinic-web typecheck  # tsc -b
pnpm --filter @vetora/clinic-web preview    # serves the built dist/
```

## Conventions

- A route is a file under `src/routes/` using `createFileRoute`; the plugin regenerates `routeTree.gen.ts` during dev and build.
- The API is reached only through `api` from `src/api/client.ts`, so every call is typed against the OpenAPI document; server state lives in TanStack Query (`useQuery` with array keys), not in component state.
- No screen text in components: every string is a key in `packages/i18n` (`t('health.title')`) that exists in `az`, `ru`, and `en`; `document.documentElement.lang` follows the chosen language, which once signed in is the one saved to the login (`_app.tsx`). A word the design system glossary lacks is added there first, then to the three locale files (`docs/design.md`, "Words").
- Values are shown through the design system's formatters from `@vetora/ui`, never raw `Intl` for `az` (`CODING_STANDARDS.md`, "Screen text"). A stored amount in minor units goes through `formatMinorUnits` with its currency (IN-4), a typed one back through `parseMinorUnits`; `formatMoney` is never called with a stored amount (`docs/design.md`, "Formatters", and `Receipt` under "Not yet"). `formatDate` and `formatTime` take a day as `YYYY-MM-DD` or a `Date` already in the practice's wall clock: a UTC instant from the API is converted first with `wallClock()` (`src/time.ts`, `date-fns` v4 and `@date-fns/tz`), and business dates are computed in the API and travel as dates (`docs/design.md`, "Formatters"). A count goes through `formatCount` with the noun's forms read from the translation files (`t(key, { returnObjects: true })`); lists of names sort with `compareText`.
- A form is React Hook Form validated by the contracts' schemas (`zodResolver`), each field a `Controller` around the design system's field and its error a message from the translation files chosen by the field, never zod's English (`src/pages/NewVisitPage.tsx`). A create's ids are made once when the form opens, so a retry changes nothing. A practice request sends `practiceParams(me)`, kept out of `session.ts` so the contracts' schemas load with the pages that call practice routes, not with the shell; a page shows what the matrix allows its roles (`can()`).
- Runtime values (Sentry DSN, environment, release) come from `/config.json`, never from `import.meta.env` at build time, so one image serves every environment.
- No personal data in URLs: search parameters hold only filters that are not personal (status, dates, location); names and phones travel in request bodies (spec 0001, "API conventions").
- Imports carry no extension (bundler resolution); `verbatimModuleSyntax` and `erasableSyntaxOnly` are on, so types are imported with `import type`, and enums, namespaces, and parameter properties are out.
- A route file exports only `Route`; the page it mounts lives under `src/pages/`, so a page test renders the page without the router, and `src/app.test.tsx` mounts the real route tree for the shell.
- A new routed place is a route file under `src/routes/_app/`, a page under `src/pages/` that renders a `PageHeader` (the page's h1) and a `PageBody`, and a row in `_app.tsx`'s `places` with its icon from the set by meaning (the artifact's `assets/Icons/README.md`) and its title key; a place some roles may not open names its `action`.
- Every page behind the shell is signed in: `_app.tsx`'s guard has read `/api/me`, so a page reads the person, the practice id and the locations with `useSuspenseQuery(meQuery)` and never from Better Auth's active organization. Sign in and sign out go through `src/session.ts`; a 401 anywhere is the router's to handle (`src/router.ts`), not a page's.
- No stylesheet of its own: styling comes from `@vetora/ui`'s stylesheet and its components, the colour scheme is light (`index.html`), and the only CSS this app may ever add is layout glue.
- Tests go beside the code as `*.test.tsx` and run with `pnpm test` at the root in jsdom (the `test` block of `vite.config.ts`) with Testing Library: `@testing-library/react`, `user-event`, and jest-dom's matchers through `src/test-setup.ts`. A page test renders the page with a `QueryClient` and the real translations (`import '../i18n'`), stubs `fetch` inside `vi.hoisted` (the typed client captures `globalThis.fetch` when it is created), and asserts what a person sees: roles, names, text; the shell test adds `user-event`'s Tab and `axe` from `vitest-axe`.

## Gotchas

- `@vetora/contracts` and `@vetora/i18n` resolve from their `dist/`: after editing either, rebuild it (`pnpm --filter @vetora/i18n build`); `pnpm dev` builds them once and does not watch them. `@vetora/ui` is watched: its `dev` script (`tsc --watch`) runs under `pnpm dev`, so a component edit reaches the browser without a rebuild.
- jsdom stays on 29 until the local Node reaches 24.15, jsdom 30's floor (`.nvmrc` says 24; the machine had 24.14.0 on 2026-10-24).
- Source maps are hidden and must never reach the image or the browser: the Dockerfile deletes `*.map` after the build and nginx answers 404 for them.
- Client side routing: nginx serves `index.html` for unknown paths; hashed assets are cached for a year, `index.html` and `/config.json` are not.
- jsdom does not move focus to a fragment link's target, which is why `AppShell`'s skip link focuses `main` itself (`docs/design.md`, the ledger); its `scrollTo` only reports "not implemented" (replaced in `src/test-setup.ts`), and it has no canvas, so the shell test's axe run leaves out `color-contrast` (seam 2's token test covers contrast) and `document-title` (the title is in `index.html`).
- A test on Vitest's fake clock (the note's save rhythm, `src/pages/VisitPage.drafts.test.tsx`) types with `fireEvent`, waits with `vi.waitFor` and fakes only `setTimeout`, `setInterval` and `Date`: user-event and Testing Library's `waitFor` wait on a `setTimeout` that only a Jest clock advances, and `fake-indexeddb` schedules on `setImmediate`, which must stay real.
- The DOM tests stub `fetch` and run no API, so a page test proves what a person sees for each answer; what the API does with a request is the API seam's (`apps/api/src/test-support.ts`). The cookie never shows in the page: it is httpOnly, and the tests have none.
- Browsers lack Azerbaijani locale data for dates, numbers and sorting, so nothing here calls `Intl` for them: the design system's formatters carry their own month and weekday names, number rules and alphabet (`docs/design.md`, "Formatters"). Counted nouns do not go through i18next's `Intl.PluralRules` plurals either: a noun's forms are one object in the translation files, picked by `formatCount` (`packages/i18n/AGENTS.md`).

## Agent skills

- [vite](../../.agents/skills/vite/): `antfu/skills`, Vite 8 (Rolldown) configuration, plugins, and the build
- [tanstack-query-best-practices](../../.agents/skills/tanstack-query-best-practices/): `deckardger/tanstack-agent-skills`, query keys, caching, mutations, and prefetching

## Related specs

- [0001 Stack and architecture](../../docs/specs/0001-stack-architecture/index.md): the clinic web app row, one origin, errors, translations
- Spec #9 (feature 4, a GitHub issue) and ADR 0003: the design system consumed from `@vetora/ui`, the status page as the first screen on it; ADR 0005: component code is the repo's, design data the artifact's
- [`docs/design.md`](../../docs/design.md): the design system as the code needs it: tokens, type, components, print, the formatters and the time zone boundary, how words flow, the ledger
