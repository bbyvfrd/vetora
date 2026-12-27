# packages/documents

## Overview

`@vetora/documents`: what the clinic prints for a client, once (ADR 0004, ADR 0018): the prescription, the discharge summary, the invoice, the vaccination certificate and the consent form, each a sheet of the design system that takes its contents (`DocumentContents`, `packages/contracts/src/documents.ts`) and a language. The web app shows them in the preview and prints drafts; `apps/renderer` prints them to the PDF that is kept.

## Key files

| File | Owns |
|---|---|
| `src/DocumentSheet.tsx` | `DocumentSheet`, the sheet for any contents, and `documentTitle` |
| `src/sheets.tsx`, `src/parts.tsx` | The five sheets, and what they share: the letterhead, the animal, the client, the medicines, the signatures |
| `src/words.ts` | A document's words in its own language (`wordsIn`), and how the screens and the documents write a name, an amount and a weight |
| `src/samples.ts` | Made up contents, one of each: the tests' here, the renderer's and the web app's (`@vetora/documents/samples`) |

## Commands

```bash
pnpm --filter @vetora/documents build      # to dist/, which the web app and the renderer import
pnpm exec vitest run --project @vetora/documents   # at the root
```

## Conventions

- A sheet works nothing out: every figure, day and word of the record is in the contents, which the API writes. It formats, and leaves out what is not known.
- Words are the `document.*` keys of `packages/i18n` and the keys the screens use for the same thing. They are read through `wordsIn(language)`, never the app's `t`: a document is in its client's language.
- A change to what a sheet prints, its words or its look, raises `DOCUMENT_TEMPLATE_VERSION` in the contracts: an issued document says which it was printed from. `documents.test.tsx` holds each version to a hash of what it prints, and fails until both are changed. The stylesheet and the formatters are not in the hash: raise it for those by hand.

_Drafted from the repo on 2026-12-27, worth a quick human pass; edit freely._
