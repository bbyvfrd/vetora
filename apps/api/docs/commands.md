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
