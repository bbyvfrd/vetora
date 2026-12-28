# Runbook

What you, the operator, do when vetora breaks, and what has to be in place before a real clinic keeps its records here (roadmap feature 18; [ADR 0023](../docs/adr/0023-backups-are-made-by-a-second-process-and-only-you-can-read-them.md)). Commands are given for staging; for production put `-d production`. `api` below stands for

```bash
api() { kamal app exec -c apps/api/config/deploy.yml -d staging "$@"; }
```

## Set up, once per environment

1. **Errors.** Make a Sentry project for the API and one for the web app, in its EU region; their DSNs are `SENTRY_DSN_API` and `SENTRY_DSN_WEB`. In both turn on "Prevent Storing of IP Addresses" and an alert that mails you on every new issue and on one that comes back. Prove the way to your inbox: `api --roles web 'node apps/api/dist/report-test-error.js'` answers "Sentry took the report", and the mail arrives within minutes.
2. **Backups.** `./infra/digitalocean.sh backups` makes the bucket, its rules, the key to it and the key pair, and says where each goes. **Put the private key in your password manager and on paper in a second place, and delete the file.** After the first night look at Sentry's Crons page: `nightly-backup` made itself there with its first run, and mails you when a night is missing or failed.
3. **Outages.** `ALERT_EMAIL=… ./infra/digitalocean.sh alerts`, once the app answers. The address has to be one of your DigitalOcean account's.
4. **A second provider**, before the first real clinic: any S3 compatible storage outside DigitalOcean whose bucket can forbid deleting (object lock, or a key that only writes and reads), with its own rules on `daily/` and `monthly/`. Fill the `OFFSITE_S3_` variables; the next quarter of an hour fills the bucket.
5. **A standby database node**, before the first real clinic: DigitalOcean then switches over by itself when the first one fails.
6. **Rehearse** the restore of one clinic and of everything on this environment, and write it down below.

## When an alert arrives

| What arrived | Look at | Then |
|---|---|---|
| The uptime check says down | `kamal app details` and `kamal app logs` of the API (`-c apps/api/config/deploy.yml`); DigitalOcean's status page; the database's page | An API that does not start names what is missing in its log. A bad deploy: `kamal rollback <version>`. The database is away: wait for the standby, or restore everything below |
| An error in Sentry | The request id in it: `kamal app logs --grep <id>` | A practice is `500` for everyone after a deploy: `api 'node apps/api/dist/migrate.js'` |
| `nightly-backup` missed or failed | `kamal app logs --roles backup` | It tries again every quarter of an hour, so look first whether it has made up for it: `api --roles backup 'node apps/api/dist/restore.js --list'`. Not running: `kamal app boot --roles backup` |
| "a practice is not in the backup" | The schema it names, and what it says. Was a restore of that clinic cut off? | The others have their backup. Bring the clinic back (below), then `api --roles backup 'node apps/api/dist/backup.js --now'`. Until then its newest backup is an earlier one, and those are deleted after 30 days |
| "files could not be copied into the backup" | The same log | The dumps are there; the files are copied the next night. Two nights in a row: is the files' bucket there, and its key? |
| Memory or disk over 80 percent | `docker stats` and `df -h` on the droplet; `kamal prune all` frees old images | The renderer is the largest; the droplet can be resized |
| The certificate expires | kamal-proxy renews by itself: `kamal proxy logs` | Port 80 has to be open, and the host has to point here |

## Restore

Everything here asks for the private key at a hidden prompt, so it runs with `--interactive`, and it says what it does as it goes. Whatever fails, or is stopped with Ctrl-C, is put back as it was, and says so. A migration, a new clinic, a backup and a restore wait for each other: exit code 2 means try again in a minute. Before restoring anything that still works, make a backup of now: `api --roles backup 'node apps/api/dist/backup.js --now'`.

```bash
api --roles backup 'node apps/api/dist/restore.js --list'   # the backups there are, the newest first
```

**One clinic**, whose records were damaged or deleted, while the others work on:

```bash
api --interactive --roles backup 'node apps/api/dist/restore.js --from daily/2026-12-26T2200Z --practice alfa'
```

It takes the newest backup with `--from latest`. The clinic cannot work for about a minute; tell them first. What they did after that backup is gone from their screens: visits, payments, **and the numbers of documents issued since, which will be given out a second time**, so go through those with them. It is kept, under the name the command prints (`before_…`), to look things up in; the same line says how to drop it. A clinic you had switched off yourself stays switched off. When it warns of logins newer than the backup, add those staff again (`add-staff`).

**When a restore was cut off** and could say nothing more (the server stopped, the database's connection was lost), this brings the clinic back to before it. When none was cut off, it takes back the last one, as a mistake, as long as what that put aside is still there; what is there now is put aside in its turn, so running it again undoes it:

```bash
api --roles backup 'node apps/api/dist/restore.js --put-back --practice alfa'
```

**Files** of patients that are missing from their bucket, of every clinic or of one:

```bash
api --interactive --roles backup 'node apps/api/dist/restore.js --files --practice alfa'
```

**Everything**, when the database is lost:

1. A new cluster beside the lost one: `export DB_CLUSTER=vetora-staging-db-2`, then `infra/digitalocean.sh database`, `roles` and `firewall`. Put its URLs into the secrets and deploy (`kamal deploy`). The API answers 503 until the next step, and the backup role makes no backup of a database without a clinic.
2. `api --interactive --roles backup 'node apps/api/dist/restore.js --from latest --everything'`. It goes into an empty database only; if somebody ran `migrate` there first, or this was cut off half way, drop the schemas `control`, `ext` and every `p_…` in it, and begin again. A clinic that was being set up that night is finished by running `provision-practice` for it again. A clinic it calls empty was not in that backup: restore it from an earlier one, before anybody works in it.
3. When the bucket of files is lost too: move `infra/.state/staging.files-key` away, run `infra/digitalocean.sh files`, put the new key into the secrets, deploy, and then `restore.js --files`.
4. Everyone signs in again, with the password they had.

When DigitalOcean itself is away, add `--offsite` to any of these, wherever they run.

**By hand**, should vetora's own command ever fail: a dump is an age file around `pg_dump`'s custom format, and the manifest beside it names the roles. As `vetora_migrator`, in an empty database that has the three base roles, for each name in `roles` first

```sql
create role "p_…_role" nologin;
grant "p_…_role" to vetora_app with inherit false, set true;
```

then `foundation.age`, then each practice's dump: `age --decrypt --identity <key file> <dump> | pg_restore --dbname=<url> --single-transaction --exit-on-error`. Then `migrate`, which grants.

## What clinics do

```bash
api --roles backup 'node apps/api/dist/key-events.js'   # visits completed, medicines dispensed, invoices paid in full, by clinic and week; [--from 2026-12-01] [--to 2026-12-31] [--practice alfa]
```

## Rehearsals

| Date | Where | What | How long | Found |
|---|---|---|---|---|
| 2026-12-28 | local, the demo clinic (30,690 rows, 2.4 MB) | every client, patient, visit and invoice deleted, then the clinic restored from a backup made minutes before | 38 s, 35 of them waiting for requests to end | nothing; the rows of all 54 tables were those of the backup |
