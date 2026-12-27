---
status: accepted
date: 2026-12-27
---

# Documents are rendered by a service the API asks, while the person waits

ADR 0004 has the print sheets rendered to PDF by headless Chromium "in the worker", and spec 0001 describes that worker as Graphile Worker, a queue in Postgres. Neither exists yet, and feature 14 would be their first user. A person who presses Print stands beside a client and waits for the paper: a queue would add a job, a state to poll or a live topic, and a way to say that it failed later, for something that takes about a second.

So, amending spec 0001 ("Documents", "Events and jobs"), spec 0002 ("Documents and files") and ADR 0004:

- **`apps/renderer` is a service of its own**, with its own image, which carries Chromium and the font. It answers one request, the contents of a document and a language, with a PDF. It runs beside the API on the private network, reaches nothing else, keeps nothing and logs no contents. ADR 0004's rule stands: no browser engine in the process that serves the clinics.
- **The API asks it within the request that issues the document**, a few at a time like the storage of files. If it does not answer, nothing is issued and the person is told (503). There is no queue; what first needs a job nobody waits for, the nightly dumps of feature 18, decides that by itself.
- **`packages/documents` holds each document once**: a React component over the design system's sheets that takes the contents, as `packages/contracts` describes them, and a language. The preview on screen and the renderer use the same one. Its words are in `packages/i18n` like all others.
- **The API writes the contents**, from the record, in the clinic's own days and times; the screen shows them and never puts a document together.
- **What is final is issued, what is not is a draft.** A draft prescription, a visit not completed and a draft invoice print through the browser, marked as drafts across the page, and nothing is kept. An issued prescription, a completed visit and an issued invoice are stored as a PDF before anybody prints them.
- **`issued_document` carries its own bytes' key, size and hash** and points at no `file`: a `file` is what somebody attached, belongs to a patient and can be taken off, and an issued document is none of these. It is append only.
- **The same contents are issued once.** The row keeps a hash of the contents, the language and the template version; asked again, the API answers with the document already there. When something changed, an invoice was paid or a visit amended, a new one is issued, and the earlier stays. The letterhead is of the branch where the visit or the sale was, wherever it is printed; a certificate and a consent form, which no branch wrote, are of the one they are printed at.
- **`DOCUMENT_TEMPLATE_VERSION`** is a number in `packages/contracts`, raised when a sheet or its words change. A test holds it to what the sheets print, so it cannot be forgotten, and the renderer refuses to print for an API of another version.
- **A consent form is printed, not recorded.** It is filled in from the record and from what the vet types, signed on paper, and its scan attached (#87). The `consent_record` of IN-2 stays with slice 8.

Rejected: Chromium started by the API as a child process. The memory and the hundreds of megabytes would then be the API's, on the machine that holds the clinics' live streams.
