---
status: accepted
date: 2026-12-27
---

# Backups are made by a second process, and only you can read them

Spec 0001 has the nightly dumps in the crontab of Graphile Worker, encrypted with a key the worker holds, written with a key that cannot delete, and restored into a new schema that is swapped into the registry. ADR 0018 left the queue to this feature. So, amending spec 0001 ("Background jobs", "Events and jobs", "Backups and recovery", "Configuration and secrets"):

- **There is still no queue.** `backup` is a second role of the API's image (Kamal), a process that asks every quarter of an hour whether the backup of the last due night exists and makes it if not. A missed hour and a failed try repair themselves, and no state is kept but the backups. Graphile Worker waits for the first job that has to join a transaction.
- **Dumps are encrypted with age to a public key** (`BACKUP_RECIPIENT`), in place of `BACKUP_ENCRYPTION_KEY`. Whoever takes the server or the bucket cannot read a backup. The private key is the operator's alone, on no server, and a restore asks for it at a hidden prompt; whoever loses it has lost the backups. The format is a standard one: `age` and `pg_restore` open a backup without vetora.
- **One snapshot for the whole night**: `ext` with `control` in one dump, one for each practice, and the row counts of every table, taken together. The manifest that names them is written last, so a backup without one never finished. No migration runs while the dumps are made: a table rewritten under the snapshot would look empty to them and to the counts.
- **Attached files and issued documents are copied too**, encrypted the same way, each once. Versioning of their bucket, the spec's first choice, would not survive the loss of the account.
- **The bucket forgets, vetora never deletes**: rules on `daily/` (30 days) and `monthly/` (a year). Spaces has no key that writes without deleting, so that protection comes with the second provider (`OFFSITE_S3_*`), which has to have one.
- **A practice is restored under its own name.** Its functions, triggers and grants name the schema, so the damaged one is renamed and kept until somebody drops it, and the registry's row does not change. While it lasts the practice is `suspended`. A restore that fails, is stopped, or whose row counts differ from the manifest's, puts the old one back; one that was cut off before it could is put back by a command (`restore --put-back`), which knows it by the mark a restore leaves on the schema for as long as it runs.
- **Key events are read from the records** of each practice by the `vetora_backup` role, which reads everything and writes nothing. They are not stored a second time.
- **A report to Sentry carries no trail of clicks or console lines**: the browser's SDK names what was clicked by its label, and labels hold names.

Rejected: a scheduled GitHub workflow (the database accepts connections only from the servers, and the bucket's key would live in a third place); the host's own cron (it is on no list of what is deployed, and a missed hour stays missed); one dump of the whole database (one clinic could not be restored from it alone).
