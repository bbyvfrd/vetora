# Grilling feature 18: monitoring and backups

What the `/grill-with-docs` session of 2026-12-27 decided about feature 18. Jeff asked for the roadmap to be built without stopping for approval (2026-12-25), so each question was answered with its recommendation and logged for him to change. Its inputs were `docs/scope/scope.md`, spec 0001 ("Errors", "Backups and recovery", "Events and jobs", "Reads across practices"), ADR 0018, `infra/digitalocean.sh` and the code on `main`. What it changes in the specs is ADR 0023.

## Facts

- **Sentry is wired into the API and the web app since the scaffold** and stays silent without an address (DSN). The API reports only what nobody caught; a file that could not be stored or a document that could not be printed is logged and answered with a 503. In the web app an error React hands to an error page is not reported, and only the frame of the app has such a page of its own.
- **Sentry's browser SDK keeps the last clicks, with the `aria-label` and `title` of what was clicked**: in vetora those hold the names of pets and clients.
- **`vetora_backup` reads every table** of `control` and of each practice, the grants pass sees to it, and nothing uses it yet.
- **Tried on the demo clinic** (Postgres 18.7): `pg_dump` as `vetora_backup` of `ext` and `control` with their three extensions, and of one practice schema, restores as `vetora_migrator` into an empty database with no error, and a practice's restores beside its own schema once that is renamed. The restored schema's definition is the same as the original's.
- **A key to one Spaces bucket reads, or reads, writes and deletes**; none writes only ([DigitalOcean, Manage access](https://docs.digitalocean.com/products/spaces/how-to/manage-access)). Rules that expire objects are a setting of the bucket ([Spaces API](https://docs.digitalocean.com/reference/api/spaces/)).
- **`doctl` makes uptime checks and their alerts** ([uptime](https://docs.digitalocean.com/reference/doctl/reference/monitoring/uptime/create/), [alert](https://docs.digitalocean.com/reference/doctl/reference/monitoring/uptime/alert/create/)).
- **Nothing is hosted yet**: no server, no Sentry project, no bucket. All of it can be built and rehearsed here, and switched on with the first server.

## Decisions

- **What is reported**: whatever nobody caught, as before, and what was caught but means that something of ours does not work: the storage, the renderer, live updates that cannot listen, a night without a backup. A rule that refuses, a stale page, a wrong password never are.
- **An error page for every page of the web app**, in the person's language, inside the frame when the frame still stands, and what led to it reported.
- **No names in a report**: the SDK's memory of clicks and of the console is off, in the web app and in the API, and a test reads what would be sent.
- **A server that is down reports nothing**, so an uptime check asks `/api/health`, which asks the database too, and mails.
- **One command sends a test error** from the server, so that the way to the inbox is proven when it is set up and whenever it is doubted.
- **No queue.** One thing runs by the clock, once a night, and nobody waits for it. A second process of the API's image, `backup`, asks every quarter of an hour whether last night's backup is there and makes it when it is not. That covers a server that was down at the hour, and a try that failed, with nothing to remember.
- **When**: at 22:00 UTC, two in the morning in Baku.
- **What**: `ext` and `control` in one dump and each practice's schema in one of its own, all from one snapshot, with the number of rows of every table beside them, and the files that patients' records point to.
- **Encrypted with [age](https://age-encryption.org)**, to a public key. The server can make a backup and cannot read one. The private key is jeff's, kept in a password manager and on paper, never on a server; a restore asks for it. Without it the backups are worthless.
- **Where**: a bucket in a second region, and the same again at a second provider once one is chosen, which only takes settings.
- **For how long**: 30 days, and the first of every month for 12 months. The bucket's own rules delete, never vetora.
- **Restoring one clinic**: the clinic is switched off, its schema put aside under another name, the dump restored under its own name, the rows counted against the backup's, migrations and grants brought up to date, and the clinic switched on. If anything fails, what was put aside comes back. What was put aside is deleted by hand, later.
- **Restoring everything** into an empty database, for the day the account or the cluster is lost.
- **Key events are counted, not collected**: visits completed, medicines dispensed and invoices paid in full, by clinic and week, from the records, whenever a command asks. No event leaves for a tracking service, and no new table.

## Left out, and why

- **Graphile Worker**: nothing yet needs a job that joins a transaction; messaging will (spec 0001, "First asynchronous consumer").
- **A page of vetora's own that shows errors and backups**: Sentry's does.
- **Traces, session replay and usage tracking**: replay would record names.
- **The hosted rehearsal, the Sentry project, the second provider and the standby node**: they need accounts and money, so they wait for jeff, listed in `infra/runbook.md`.

## Tickets

1. **A production error reaches you.**
2. **A backup every night.**
3. **A clinic restored from it.**
4. **Key events counted by clinic.**
