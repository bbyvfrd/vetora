# Operator commands

The commands an operator runs, for a new clinic or where no screen reaches (its manager keeps the staff and the price list under Settings since #102 to #106): how each is called, and what the files they read hold. Each entry file's own comment has the file's format field by field and the exit codes (0 done, 1 refused or not completed). They write as the migrator, audited as `migration:<command>`, and log ids and counts, never a name, a handle or a password ([AGENTS.md](../AGENTS.md), Conventions). `migrate` is in AGENTS.md, Commands.

On a server the same command is `node apps/api/dist/<command>.js …` through `kamal app exec`; locally they read `.env` when present, so they write to this checkout's `vetora`.

## The practice and its staff

```bash
pnpm --filter @vetora/api provision-practice -- --slug alfa --name "Alfa Vet" --manager-handle dr.aliyeva --manager-name "Dr Aliyeva" --location-name "Nərimanov"   # [--time-zone Asia/Baku] [--languages az,ru], the first language is the default; asks the manager's password; prints the id; safe to rerun
pnpm --filter @vetora/api add-staff -- --practice alfa --handle dr.leyla --name "Leyla Həsənova" --roles veterinarian   # several roles comma joined; asks the password; prints the login id; safe to rerun
pnpm --filter @vetora/api reset-password -- --practice alfa --handle dr.leyla   # asks the new password; ends the person's sessions
pnpm --filter @vetora/api unlock-login -- --practice alfa --handle dr.leyla
pnpm --filter @vetora/api reset-two-factor -- --practice alfa --handle dr.aliyeva   # takes the authenticator app off a manager who lost the phone and the recovery codes and has no other manager; ends their sessions; make sure who is asking
```

## What a practice sells and holds

```bash
pnpm --filter @vetora/api load-services -- --practice alfa --file services.json    # the price list; matched by name in any language, so a rerun updates and doubles nothing
pnpm --filter @vetora/api load-products -- --practice alfa --file products.json    # products with their prices and doses per species, the same way; `minStock` is the quantity below which it runs low; `isControlled` puts every movement of it in the controlled drug register; a product's stock unit and whether it is controlled cannot change once it was received or prescribed
pnpm --filter @vetora/api receive-stock -- --practice alfa --file delivery.json --received-by dr.leyla   # one supplier's delivery; the staff member named is the actor of every row; a document already received is refused, so a rerun counts nothing twice
```

Each reads one JSON file, all of it or none: a refusal names the entry or the line, counted from 0, or the path of the field in the file, never the value. `src/file-command.ts` is the part they share. A relative path is read from `apps/api`, where pnpm runs the script.

## Monitoring and backups

```bash
pnpm --filter @vetora/api report-test-error                       # one error to Sentry, to prove the way to the operator's inbox
pnpm --filter @vetora/api backup -- --now                         # a backup of now; without --now the process that makes a missing night, and stays (the `backup` role on a server)
pnpm --filter @vetora/api restore -- --list                       # --from <backup|latest> with --practice <code> or --everything; --files [--practice <code>], --put-back --practice <code>; --offsite for the second provider; asks for the private key
pnpm --filter @vetora/api key-events                              # [--from <day>] [--to <day>] [--practice <code>]: what each clinic did by week, tab separated
```

`infra/runbook.md` says when to use which, and ADR 0023 why they are as they are. Rules for whoever changes them:

- Their engines are in `src/platform/backup/`: `make.ts` and `restore.ts` over `dump.ts` (`pg_dump` and `pg_restore` joined to age), `vault.ts` (a bucket that nothing here can delete from) and `manifest.ts`.
- The Postgres client has the server's major version: the image installs it (`apps/api/Dockerfile`), and locally and in the tests `infra/pg-client` runs the compose container's. A new major changes the image, `compose.yaml` and the cluster together.
- A backup shares the migrate lock while it dumps: a table rewritten under its snapshot would look empty to the dump and to the count alike. So `migrate` answers 2 for that minute.
- The configuration is `loadBackupConfig()`, given to the `backup` role alone; the API never holds a key to a backup.
- A schema, a role or an extension that a practice needs beyond its own schema has to be in the foundation's dump, or be made by `restoreEverything()`; `backup.test.ts` restores everything into an empty database.
