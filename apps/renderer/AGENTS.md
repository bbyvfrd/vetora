# apps/renderer

## Overview

`@vetora/renderer`: prints a document to PDF with the Chromium that Playwright pins (ADR 0018). A small Hono service only the API reaches: `POST /render` takes a `RenderRequest` (`packages/contracts/src/documents.ts`) and answers the PDF; `GET /up` says it runs. It has no database, no secrets and nothing to keep.

## Key files

| File | Owns |
|---|---|
| `src/app.ts` | The two routes: 400 what is not a document, 409 another template version than its own, 500 not printed |
| `src/print.tsx` | The page: a `DocumentSheet` (`@vetora/documents`) with the stylesheet and the font inside it, no script, no network; one browser for as long as it lives |
| `src/config.ts`, `src/log.ts`, `src/index.ts` | The environment, the logger, startup and a clean stop |
| `Dockerfile` | The image: Turborepo's prune, then Chromium and what it links to |

## Commands

```bash
pnpm --filter @vetora/renderer browser   # once per machine: the Chromium to print with, unless CHROMIUM_PATH in .env names one
pnpm --filter @vetora/renderer dev       # on this checkout's port (3100 + slot); pnpm dev at the root runs it too
pnpm exec vitest run --project @vetora/renderer   # at the root: prints with the real browser
```

## Rules

- What it is sent names people: a log line holds the kind, the language, the size and the time, and an error never says what was in the request.
- It is a Kamal accessory of the API (`apps/api/config/deploy.yml`), with no published port. `kamal deploy` leaves accessories as they are: after a change to a document the image is built and `kamal accessory reboot renderer` runs before the API goes out, as the staging workflow does. In between, issuing answers 503 and changes nothing.
- `playwright-core` is pinned exactly, its Chromium with it: read the changelog before a bump, then look at the five PDFs.

_Drafted from the repo on 2026-12-27, worth a quick human pass; edit freely._
