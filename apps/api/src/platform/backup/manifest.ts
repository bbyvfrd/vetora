import { z } from 'zod'

/** One encrypted `pg_dump` of a backup, and what must be in it. */
const Dump = z.object({
  /** Its name beside the manifest. */
  file: z.string(),
  bytes: z.number().int().positive(),
  /** Of the encrypted file, as it was stored. */
  sha256: z.string().length(64),
  /** How many rows each table held in the snapshot the dump was made from. */
  rows: z.record(z.string(), z.number().int()),
})

/** The dump of one practice, with what brings it back into a database that has never heard of it. */
const PracticeDump = Dump.extend({
  practiceId: z.uuid(),
  slug: z.string(),
  schema: z.string(),
  role: z.string(),
  /** The newest migration its schema had. */
  migration: z.string(),
})

/**
 * What a backup is made of (ADR 0023): written last, so a backup without one never finished. It is not encrypted, so
 * that a backup can be found and checked without the private key, and names no person.
 */
export const Manifest = z.object({
  takenAt: z.iso.datetime(),
  /** The API's version that made it. */
  version: z.string(),
  /** `ext` and `control`: the extensions, the practices, the logins. */
  foundation: Dump,
  /** The role of every practice in the registry, one that is being provisioned included: `ext` grants them its use. */
  roles: z.array(z.string()),
  practices: z.array(PracticeDump),
})

export type Manifest = z.output<typeof Manifest>
export type Dump = z.output<typeof Dump>
export type PracticeDump = z.output<typeof PracticeDump>

/** Backups of the last 30 days, and the first of each month for a year: the bucket's own rules delete them. */
export const DAILY = 'daily/'
export const MONTHLY = 'monthly/'
/** The files patients' records point to, each once, under the key it has in their own bucket. */
export const FILES = 'files/'

/** The backup process, `backup --now` and nothing else hold this advisory lock: one backup is made at a time. */
export const BACKUP_LOCK_KEY = 20261227

export const manifestKey = (name: string) => `${name}/manifest.json`

/** When the backup of a night is due: two in the morning in Baku. */
const DUE_HOUR_UTC = 22
/** The same as a crontab reads it, for the monitor that expects it. */
export const DUE_CRONTAB = `0 ${DUE_HOUR_UTC} * * *`

/** The last moment a backup was due. */
export function lastDue(now: Date): Date {
  const due = new Date(now)
  due.setUTCHours(DUE_HOUR_UTC, 0, 0, 0)
  if (due > now) due.setUTCDate(due.getUTCDate() - 1)
  return due
}

/** A backup's name: where its dumps and its manifest are, `daily/2026-12-26T2200Z`. */
export const backupName = (at: Date) => `${DAILY}${at.toISOString().slice(0, 16).replace(':', '')}Z`

/** The name of the copy that stays for a year: `monthly/2026-12`. */
export const monthlyName = (at: Date) => `${MONTHLY}${at.toISOString().slice(0, 7)}`
