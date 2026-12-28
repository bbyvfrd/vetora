import { readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Decrypter, generateIdentity, identityToRecipient } from 'age-encryption'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import {
  type ApiPractice,
  type CommandRun,
  call,
  commandEnv,
  provisionApiPractice,
  runCommand,
  startReceiver,
  startStorage,
} from '../../test-support.js'
import { type BackupConfig, loadConfig } from '../config.js'
import { MIGRATE_LOCK_KEY, migrate, PRACTICE_MIGRATIONS_FOLDER } from '../db/migrator.js'
import { provisionInput, provisionPractice } from '../db/provisioning.js'
import {
  connectTestClient,
  databaseTestsEnabled,
  resetTestDatabase,
  TEST_PASSWORD,
  type TestClient,
  testDatabaseUrls,
  withExtraMigration,
} from '../db/test-support.js'
import { log } from '../log.js'
import { forgetPractice } from '../practice-registry.js'
import { dumpInto } from './dump.js'
import { lacking, makeBackup } from './make.js'
import { BACKUP_LOCK_KEY, backupName, lastDue, type Manifest } from './manifest.js'
import { backupsIn, putBack, restoreEverything, restoreFiles, restorePractice } from './restore.js'
import { openVault } from './vault.js'

/**
 * The backups and the way back from them (ADR 0023; #119, #120) at seam 2: two practices in vetora_test, a storage of
 * the test's own with the bucket of files and two destinations, and the Postgres client of the compose container
 * (infra/pg-client). The cases of a describe are one walk, in order.
 */

// The commands find pg_dump and pg_restore the way they do anywhere: on the PATH.
process.env.PATH = `${fileURLToPath(new URL('../../../../../infra/pg-client', import.meta.url))}:${process.env.PATH}`

const NIGHT = new Date('2026-12-26T22:00:00Z')
const DAILY = 'daily/2026-12-26T2200Z'
const MONTHLY = 'monthly/2026-12'

describe('when a backup is due', () => {
  it('is the last ten in the evening of UTC, two in the morning in Baku', () => {
    expect(lastDue(new Date('2026-12-26T22:00:00Z'))).toEqual(NIGHT)
    expect(lastDue(new Date('2026-12-27T21:59:59Z'))).toEqual(NIGHT)
    expect(lastDue(new Date('2027-01-01T03:00:00Z'))).toEqual(new Date('2026-12-31T22:00:00Z'))
  })
})

describe.skipIf(!databaseTestsEnabled())('backups and restores', () => {
  const urls = databaseTestsEnabled() ? testDatabaseUrls() : { migrator: '', app: '', backup: '' }
  let identity: string
  let config: BackupConfig
  let storage: Awaited<ReturnType<typeof startStorage>>
  let admin: TestClient
  let alfa: ApiPractice
  let beta: ApiPractice

  const files = loadConfig()
  const bucket = (name: string) => ({ ...files, S3_BUCKET: name })
  const make = (at = NIGHT) => makeBackup({ config, files, at, version: 'test', log })
  const vault = () => openVault(config.destinations[0])
  const stored = (path: string) => {
    const found = storage.stored.get(path)
    if (!found) throw new Error(`nothing at ${path}`)
    return found
  }
  const paths = (under: string) => [...storage.stored.keys()].filter((path) => path.startsWith(under)).sort()

  /** A practice's settings, its branch among them, as its screens read them. */
  const settingsOf = async (practice: ApiPractice) => {
    const answer = await practice.request(practice.manager, '/settings')
    return { status: answer.status, body: await answer.text() }
  }
  const rename = async (practice: ApiPractice, name: string) => {
    await admin.query("select set_config('app.actor_id', $1, false)", [practice.managerId])
    await admin.query(`update "${practice.schema}".location set name = $1`, [name])
  }
  const statusOf = async (practice: ApiPractice) =>
    (await admin.query('select status from control.practice where id = $1', [practice.practiceId])).rows[0]?.status
  const schemasLike = async (pattern: string) =>
    (
      await admin.query<{ name: string }>('select nspname as name from pg_namespace where nspname like $1 order by 1', [
        pattern,
      ])
    ).rows.map((row) => row.name)

  const dropped = async (schemas: string[]) => {
    for (const schema of schemas) await admin.query(`drop schema "${schema}" cascade`)
  }

  beforeAll(async () => {
    await resetTestDatabase()
    await migrate({ url: urls.migrator })
    storage = await startStorage()
    identity = await generateIdentity()
    config = {
      DATABASE_URL_BACKUP: urls.backup,
      BACKUP_RECIPIENT: await identityToRecipient(identity),
      destinations: [bucket('backups'), bucket('offsite')],
    }
    alfa = await provisionApiPractice(urls)
    beta = await provisionApiPractice(urls)
    admin = await connectTestClient(urls.migrator, 'backup-test')
    for (const [practice, name] of [
      [alfa, 'one'],
      [alfa, 'two'],
      [beta, 'three'],
    ] as const) {
      const bytes = new TextEncoder().encode(`the file ${name}`)
      await openVault(files).storeBytes(`${practice.practiceId}/${name}`, bytes, 'image/png')
    }
  }, 60_000)

  beforeEach(() => {
    storage.down = false
    forgetPractice()
  })

  afterAll(async () => {
    await admin?.end()
    await storage?.close()
    await resetTestDatabase()
  })

  describe('a backup', () => {
    it('is one encrypted dump for the foundation and one for each practice in every destination, and a manifest that counts them', async () => {
      expect(await lacking(config, NIGHT, log)).toEqual(['backups', 'offsite'])
      expect(await make()).toMatchObject({ status: 'made', name: DAILY, practices: 2, files: 6 })
      expect(await lacking(config, NIGHT, log)).toEqual([])

      for (const place of [`/backups/${DAILY}/`, `/offsite/${DAILY}/`]) {
        expect(paths(place)).toEqual(
          [`${alfa.schema}.age`, `${beta.schema}.age`, 'foundation.age', 'manifest.json']
            .map((file) => `${place}${file}`)
            .sort(),
        )
        const manifest = JSON.parse(stored(`${place}manifest.json`).bytes.toString()) as Manifest
        expect(manifest.foundation.rows).toMatchObject({ practice: 2, member: 2, user: 2 })
        const [first] = manifest.practices
        expect(first).toMatchObject({ practiceId: alfa.practiceId, slug: alfa.slug, schema: alfa.schema })
        expect(first?.rows).toMatchObject({ location: 1, staff_member: 1, client: 0 })
        expect(first?.migration).toMatch(/^\d{14}_/)
        const dump = stored(`${place}${first?.file}`)
        expect(dump.bytes.byteLength).toBe(first?.bytes)
        expect(dump.sha256).toBe(first?.sha256)
        expect(dump.signed).toBe(true)
      }
    })

    it('opens with the private key alone, and says nothing without it: no name, no table', async () => {
      const { bytes } = stored(`/backups/${DAILY}/${alfa.schema}.age`)
      expect(bytes.toString('latin1')).toMatch(/^age-encryption\.org\/v1/)
      expect(bytes.toString('latin1')).not.toContain('staff_member')
      const decrypter = new Decrypter()
      decrypter.addIdentity(identity)
      const opened = Buffer.from(await decrypter.decrypt(new Uint8Array(bytes))).toString('latin1')
      expect(opened).toMatch(/^PGDMP/)
      expect(opened).toContain('staff_member')
      const readable = paths('/backups/').filter((path) => path.endsWith('manifest.json'))
      for (const path of readable) expect(stored(path).bytes.toString()).not.toContain(alfa.managerHandle)
      expect(readdirSync(tmpdir()).filter((name) => name.startsWith('vetora-backup-'))).toEqual([])
    })

    it('is kept for the month too when it is the first of it, and copies each file once', async () => {
      expect(stored(`/backups/${MONTHLY}/manifest.json`).bytes).toEqual(stored(`/backups/${DAILY}/manifest.json`).bytes)
      const before = stored(`/backups/${MONTHLY}/foundation.age`)
      const copy = stored(`/offsite/files/${alfa.practiceId}/one`)
      expect(copy.bytes.toString('latin1')).not.toContain('the file one')
      expect(copy.copyOf).toBe('image/png')

      const next = new Date('2026-12-27T22:00:00Z')
      expect(await make(next)).toMatchObject({ status: 'made', name: 'daily/2026-12-27T2200Z', files: 0 })
      expect(await make(next)).toEqual({ status: 'there-already' })
      expect(stored(`/backups/${MONTHLY}/foundation.age`)).toBe(before)
    })

    it('goes only where it is missing: a destination that was away gets it at the next try, and keeps no other from its own', async () => {
      for (const [away, there] of [
        ['offsite', 'backups'],
        ['backups', 'offsite'],
      ] as const) {
        const at = new Date(away === 'offsite' ? '2026-12-28T22:00:00Z' : '2026-12-25T22:00:00Z')
        storage.down = away
        // Nobody can say whether the one away has it, and the other is told to be without.
        expect(await lacking(config, at, log)).toEqual([there])
        await expect(make(at)).rejects.toThrow(away)
        expect(await lacking(config, at, log)).toEqual([])
        storage.down = false
        const manifest = stored(`/${there}/${backupName(at)}/manifest.json`)
        expect(await lacking(config, at, log)).toEqual([away])
        expect(await make(at)).toMatchObject({ status: 'made' })
        expect(await lacking(config, at, log)).toEqual([])
        expect(stored(`/${there}/${backupName(at)}/manifest.json`)).toBe(manifest)
      }
    })

    it('copies the other files when one cannot be read, and that one the night after', async () => {
      const path = `/${files.S3_BUCKET}/${alfa.practiceId}/one`
      const copy = `/backups/files/${alfa.practiceId}/one`
      storage.stored.delete(copy)
      storage.stored.delete(`/backups/files/${beta.practiceId}/three`)
      storage.down = path
      expect(await make(new Date('2026-12-24T22:00:00Z'))).toMatchObject({ status: 'made', files: 1 })
      expect(storage.stored.has(copy)).toBe(false)
      storage.down = false
      expect(await make(new Date('2026-12-23T22:00:00Z'))).toMatchObject({ status: 'made', files: 1 })
      expect(storage.stored.has(copy)).toBe(true)
    })

    it('holds off a migration while it dumps, so that no table is rewritten under it', async () => {
      const backup = make(new Date('2026-12-22T22:00:00Z'))
      const shared = `select 1 from pg_locks where locktype = 'advisory' and mode = 'ShareLock' and granted`
      await expect.poll(async () => (await admin.query(shared)).rowCount, { interval: 5 }).toBe(1)
      expect((await migrate({ url: urls.migrator })).status).toBe('lock-held')
      expect(await backup).toMatchObject({ status: 'made' })
      expect((await migrate({ url: urls.migrator })).status).toBe('applied')
    })

    it('counts without its files: those that could not be copied are copied the next night', async () => {
      storage.down = files.S3_BUCKET
      const at = new Date('2026-12-29T22:00:00Z')
      expect(await make(at)).toMatchObject({ status: 'made', files: 0 })
    })

    it('says what the Postgres client said, without the value it quotes', async () => {
      const what = { url: urls.backup, snapshot: 'Leyla', what: ['--schema=ext'], recipient: config.BACKUP_RECIPIENT }
      const path = join(tmpdir(), 'vetora-no-dump')
      onTestFinished(() => rmSync(path, { force: true }))
      await expect(dumpInto(path, what)).rejects.toThrow(/invalid snapshot identifier: "…"$/)
    })

    it('waits for a migration, and for another backup', async () => {
      const puts = storage.puts
      for (const key of [MIGRATE_LOCK_KEY, BACKUP_LOCK_KEY]) {
        await admin.query('select pg_advisory_lock($1)', [key])
        expect(await make(new Date('2026-12-30T22:00:00Z'))).toEqual({ status: 'busy' })
        await admin.query('select pg_advisory_unlock($1)', [key])
      }
      expect(storage.puts).toBe(puts)
    })

    it('is listed the newest first, the monthly ones after the daily', async () => {
      expect(await backupsIn(vault())).toEqual([
        'daily/2026-12-29T2200Z',
        'daily/2026-12-28T2200Z',
        'daily/2026-12-27T2200Z',
        DAILY,
        'daily/2026-12-25T2200Z',
        'daily/2026-12-24T2200Z',
        'daily/2026-12-23T2200Z',
        'daily/2026-12-22T2200Z',
        MONTHLY,
      ])
    })
  })

  describe('a practice', () => {
    const source = async (name = DAILY) => {
      const manifest = await vault().manifest(name)
      if (!manifest) throw new Error(`${name} has no manifest`)
      return { vault: vault(), name, manifest, identity, url: urls.migrator, practice: alfa.slug, settleMs: 0, log }
    }

    beforeAll(async () => {
      await alfa.addStaff('late.comer', ['receptionist'])
      await rename(alfa, 'Damaged')
      await rename(beta, 'Renamed since')
    })

    const isAsBefore = async () => {
      expect(await statusOf(alfa)).toBe('active')
      expect(await schemasLike('before%')).toEqual([])
      forgetPractice()
      expect((await settingsOf(alfa)).body).toContain('Damaged')
    }

    it('stays as it was when the key is another one', async () => {
      const other = await generateIdentity()
      await expect(restorePractice({ ...(await source()), identity: other })).rejects.toThrow('does not open')
      await expect(restorePractice({ ...(await source()), identity: 'secret' })).rejects.toThrow('AGE-SECRET-KEY-')
      await isAsBefore()
    })

    it('stays as it was when the dump is not the one of the manifest, or breaks off', async () => {
      const path = `/backups/${DAILY}/${alfa.schema}.age`
      const whole = stored(path)
      const cut = whole.bytes.subarray(0, whole.bytes.byteLength - 1000)
      storage.stored.set(path, { ...whole, bytes: cut })
      await expect(restorePractice(await source())).rejects.toThrow('not what its manifest says')

      // Even one whose hash is right: age knows where a file ends.
      const cutOff = await source()
      const { createHash } = await import('node:crypto')
      const sha256 = createHash('sha256').update(cut).digest('hex')
      cutOff.manifest.practices = cutOff.manifest.practices.map((dump) => ({ ...dump, sha256 }))
      await expect(restorePractice(cutOff)).rejects.toThrow()
      storage.stored.set(path, whole)
      await isAsBefore()
    })

    it('comes back as it was when the backup turns out to hold other rows than were counted', async () => {
      const wrong = await source()
      for (const dump of wrong.manifest.practices) dump.rows.location = 7
      await expect(restorePractice(wrong)).rejects.toThrow('other rows than the backup in location')
      await isAsBefore()
    })

    it('waits for a migration', async () => {
      await admin.query('select pg_advisory_lock($1)', [MIGRATE_LOCK_KEY])
      expect(await restorePractice(await source())).toEqual({ status: 'lock-held' })
      await admin.query('select pg_advisory_unlock($1)', [MIGRATE_LOCK_KEY])
      await isAsBefore()
    })

    it('is not restored when it is unknown, here or in the backup', async () => {
      expect(await restorePractice({ ...(await source()), practice: 'nobody' })).toEqual({ status: 'not-registered' })
      const without = await source()
      without.manifest.practices = []
      expect(await restorePractice(without)).toEqual({ status: 'not-in-backup' })
    })

    it('is as it was at the backup, for the API too, while the other keeps what it did since', async () => {
      const restoring = restorePractice({ ...(await source()), settleMs: 1500 })
      // Switched off meanwhile: whoever works there is told so, and nothing they save is lost in between.
      await expect.poll(() => statusOf(alfa), { timeout: 10_000 }).toBe('suspended')
      forgetPractice()
      expect((await settingsOf(alfa)).status).toBe(403)

      const outcome = await restoring
      expect(outcome).toEqual({
        status: 'restored',
        atWork: true,
        putAside: [expect.stringMatching(/^before_\d{8}T\d{9}_/)],
        newerLogins: [expect.any(String)],
      })
      forgetPractice()
      expect(await statusOf(alfa)).toBe('active')
      const restored = await settingsOf(alfa)
      expect(restored.status).toBe(200)
      expect(restored.body).not.toContain('Damaged')
      expect((await settingsOf(beta)).body).toContain('Renamed since')
    })

    it('keeps what was there under the other name, and works on', async () => {
      const [aside] = await schemasLike('before%')
      const kept = await admin.query(`select name from "${aside}".location`)
      expect(kept.rows).toEqual([{ name: 'Damaged' }])
      const added = await alfa.addStaff('after.wards', ['receptionist'])
      expect((await alfa.request(added, '/settings')).status).toBeLessThan(500)
      await dropped([aside ?? ''])
    })

    it('is put back when the operator stops the restore, while it waits and while it restores', async () => {
      const stopped = async (settleMs: number, when: () => Promise<boolean>) => {
        const controller = new AbortController()
        const restoring = restorePractice({ ...(await source()), settleMs, signal: controller.signal })
        restoring.catch(() => undefined)
        await expect.poll(when, { timeout: 10_000, interval: 5 }).toBe(true)
        controller.abort(new Error('stopped'))
        await expect(restoring).rejects.toThrow()
        expect(await schemasLike('before%')).toEqual([])
        expect(await statusOf(alfa)).toBe('active')
        forgetPractice()
        expect((await settingsOf(alfa)).status).toBe(200)
      }
      await stopped(60_000, async () => (await statusOf(alfa)) === 'suspended')
      await stopped(0, async () => (await schemasLike('before%')).length > 0)
    })

    /** As a process that was killed leaves it: marked, switched off, and as far as `sql` takes it. */
    const cutOff = async (undertaking: string, sql: string) => {
      await admin.query(`comment on schema "${alfa.schema}" is 'vetora:${undertaking}:active'`)
      await admin.query(`update control.practice set status = 'suspended' where id = $1`, [alfa.practiceId])
      await admin.query(sql)
    }
    const by = () => ({ url: urls.migrator, practice: alfa.slug, settleMs: 0, log })
    const nameOfAlfa = async () => {
      forgetPractice()
      expect((await settingsOf(alfa)).status).toBe(200)
      return (await admin.query(`select name from "${alfa.schema}".location`)).rows[0]?.name
    }

    it('is brought back by hand after a restore that was cut off, and is not restored over before that', async () => {
      const older = `before_20261227T090000000_${alfa.practiceId}`
      const aside = `before_20261228T090000000_${alfa.practiceId}`
      await rename(alfa, 'The real one')
      // An earlier restore's, which is not what is to come back.
      await admin.query(`create schema "${older}"`)
      const putAside = [older]
      const back = { status: 'put-back', interrupted: true }

      // While it waited: the clinic was only switched off.
      await cutOff('restore', 'select 1')
      expect(await restorePractice(await source())).toEqual({ status: 'interrupted' })
      expect(await putBack(by())).toEqual({ ...back, putAside })
      expect(await nameOfAlfa()).toBe('The real one')

      // While it restored: half of something is in the place of the clinic's records, with the mark of an older backup.
      await cutOff(
        'restore',
        `alter schema "${alfa.schema}" rename to "${aside}"; create schema "${alfa.schema}";
         comment on schema "${alfa.schema}" is 'vetora:restore:active'`,
      )
      expect(await restorePractice(await source())).toEqual({ status: 'interrupted' })
      expect(await putBack(by())).toEqual({ ...back, putAside })
      expect(await nameOfAlfa()).toBe('The real one')

      // While it put back a restore that was a mistake: what it brought is put aside again.
      await cutOff(
        'put-back',
        `alter schema "${alfa.schema}" rename to "${aside}"; alter schema "${older}" rename to "${alfa.schema}"`,
      )
      expect(await putBack(by())).toEqual({ ...back, putAside: [expect.stringMatching(/^before_/)] })
      expect(await nameOfAlfa()).toBe('The real one')
      await dropped(await schemasLike('before%'))
    })

    it('is put back after a restore that was a mistake, and that can be taken back too', async () => {
      const restored = await restorePractice(await source())
      expect(restored).toMatchObject({ status: 'restored', atWork: true })
      expect(await nameOfAlfa()).not.toBe('The real one')
      for (const real of [true, false, true]) {
        expect(await putBack(by())).toMatchObject({ status: 'put-back', interrupted: false })
        expect((await nameOfAlfa()) === 'The real one').toBe(real)
      }
      await dropped(await schemasLike('before%'))
    })

    it('is not touched by a put-back that has nothing to put back, fails or is stopped', async () => {
      const suspend = `update control.practice set status = $2 where id = $1`
      await admin.query(suspend, [alfa.practiceId, 'suspended'])
      expect(await putBack(by())).toEqual({ status: 'nothing-aside' })
      expect(await statusOf(alfa)).toBe('suspended')
      await admin.query(suspend, [alfa.practiceId, 'active'])
      expect(await putBack({ ...by(), practice: 'nobody' })).toEqual({ status: 'not-registered' })

      // What is aside cannot be brought up to the code's migrations.
      const older = `before_20261227T090000000_${alfa.practiceId}`
      await admin.query(`create schema "${older}" authorization vetora_migrator`)
      await admin.query(`create table "${older}".location (id int)`)
      await expect(putBack(by())).rejects.toThrow()
      expect([await statusOf(alfa), await nameOfAlfa()]).toEqual(['active', 'The real one'])

      const controller = new AbortController()
      const stopped = putBack({ ...by(), settleMs: 60_000, signal: controller.signal })
      stopped.catch(() => undefined)
      await expect.poll(() => statusOf(alfa)).toBe('suspended')
      controller.abort(new Error('stopped'))
      await expect(stopped).rejects.toThrow()
      expect([await statusOf(alfa), await nameOfAlfa()]).toEqual(['active', 'The real one'])
      await dropped(await schemasLike('before%'))
    })

    it('stays switched off when it was, and comes back when its schema is gone', async () => {
      await admin.query(`update control.practice set status = 'suspended' where id = $1`, [alfa.practiceId])
      await admin.query(`alter schema "${alfa.schema}" rename to "gone"`)
      expect(await restorePractice(await source())).toMatchObject({ status: 'restored', atWork: false })
      expect(await statusOf(alfa)).toBe('suspended')
      await admin.query(`update control.practice set status = 'active' where id = $1`, [alfa.practiceId])
      expect(await nameOfAlfa()).not.toBe('The real one')
      // Nothing was there to put aside.
      expect(await schemasLike('before%')).toEqual([])
      await dropped(['gone'])
    })

    it('is brought up to the migrations and the grants of the code when the backup is older', async () => {
      const newer = withExtraMigration(
        PRACTICE_MIGRATIONS_FOLDER,
        '29990101000000_later',
        'alter table location add column later int',
      )
      const failing = withExtraMigration(PRACTICE_MIGRATIONS_FOLDER, '29990101000000_broken', 'select 1 / 0')
      const isThere = `select exists(select from pg_attribute where attrelid = '"${alfa.schema}".location'::regclass and attname = 'later') as there,
        has_schema_privilege('${alfa.role}', '${alfa.schema}', 'USAGE') as granted`
      try {
        await expect(restorePractice({ ...(await source()), practiceFolder: failing })).rejects.toThrow('division')
        expect(await schemasLike('before%')).toEqual([])
        expect((await admin.query(isThere)).rows).toEqual([{ there: false, granted: true }])

        const outcome = await restorePractice({ ...(await source()), practiceFolder: newer })
        expect((await admin.query(isThere)).rows).toEqual([{ there: true, granted: true }])
        expect(await statusOf(alfa)).toBe('active')
        if (outcome.status === 'restored') await dropped(outcome.putAside)
      } finally {
        for (const folder of [newer, failing]) rmSync(folder, { recursive: true })
      }
    })
  })

  describe('the files', () => {
    const lost = () => storage.stored.delete(`/${files.S3_BUCKET}/${alfa.practiceId}/one`)
    const everyFile = () => ({ vault: vault(), identity, files: openVault(files), url: urls.migrator })

    it('that the bucket lacks come back as they were, of one practice or of all', async () => {
      lost()
      expect(await restoreFiles({ ...everyFile(), practice: beta.slug })).toEqual({ status: 'restored', files: 0 })
      expect(await restoreFiles({ ...everyFile(), practice: 'nobody' })).toEqual({ status: 'not-registered' })
      expect(await restoreFiles({ ...everyFile(), practice: alfa.slug })).toEqual({ status: 'restored', files: 1 })
      const back = stored(`/${files.S3_BUCKET}/${alfa.practiceId}/one`)
      expect(back.bytes.toString()).toBe('the file one')
      expect(back.type).toBe('image/png')
      expect(await restoreFiles(everyFile())).toEqual({ status: 'restored', files: 0 })
    })
  })

  describe('the commands', () => {
    const env = async (more: Record<string, string> = {}): Promise<Record<string, string>> => ({
      ...commandEnv(urls),
      HOME: process.env.HOME ?? '',
      DATABASE_URL_BACKUP: urls.backup,
      BACKUP_RECIPIENT: config.BACKUP_RECIPIENT,
      ...Object.fromEntries(
        Object.entries(process.env).flatMap(([name, value]) =>
          name.startsWith('S3_') ? [[`BACKUP_${name}`, value ?? '']] : [],
        ),
      ),
      BACKUP_S3_BUCKET: 'backups',
      // As a server hands on what is not set.
      OFFSITE_S3_ENDPOINT: '',
      ...more,
    })
    const watchedFor = (ms: number) => {
      const from = Date.now()
      return () => Date.now() - from > ms
    }
    const said = (run: CommandRun) => run.lines.map((line) => line.msg)

    it('backup --now makes one at once, and Sentry hears of its start and its end', async () => {
      const receiver = await startReceiver()
      const run = await runCommand('backup', ['--now'], await env({ SENTRY_DSN_API: receiver.dsn }))
      expect(said(run)).toContain('backup made')
      expect(run.code).toBe(0)
      const checkIns = receiver.sent.join('\n')
      expect(checkIns).toMatch(/"status":"in_progress"/)
      expect(checkIns).toMatch(/"status":"ok"/)
      expect(checkIns).toContain('0 22 * * *')
      expect(checkIns).not.toContain(alfa.managerHandle)
      await receiver.close()
    }, 60_000)

    it('backup --now fails, and says so to Sentry, when the storage does not answer', async () => {
      const receiver = await startReceiver()
      storage.down = 'backups'
      const run = await runCommand('backup', ['--now'], await env({ SENTRY_DSN_API: receiver.dsn }))
      expect(run.code).toBe(1)
      const heard = receiver.sent.join('\n')
      expect(heard).toMatch(/"status":"error"/)
      expect(heard).toContain('the backup was not made')
      await receiver.close()
    }, 60_000)

    it('backup makes the last night when it is missing, watches on, and ends at once when it is told to', async () => {
      const due = `/backups/${backupName(lastDue(new Date()))}/manifest.json`
      storage.stored.delete(due)
      const run = await runCommand('backup', [], await env(), undefined, () => storage.stored.has(due))
      expect(run.code).toBe(0)
      expect(said(run)).toContain('watching over the backups')

      const made = stored(due)
      const again = await runCommand('backup', [], await env(), undefined, watchedFor(3000))
      expect(again.code).toBe(0)
      expect(stored(due)).toBe(made)
      expect(said(again)).toEqual(['watching over the backups'])
    }, 60_000)

    it('backup names what is not configured', async () => {
      const run = await runCommand('backup', [], await env({ BACKUP_RECIPIENT: 'nothing', BACKUP_S3_BUCKET: '' }))
      expect(run.code).toBe(1)
      expect(JSON.stringify(run.lines)).toContain('BACKUP_RECIPIENT')
    })

    it.each([
      [[]],
      [['--from', 'latest']],
      [['--list', '--files']],
      [['--from', 'latest', '--practice', 'a', '--everything']],
      [['--put-back']],
    ])('restore asks for one thing at a time: %j', async (args) => {
      const run = await runCommand('restore', args, await env())
      expect(run.code).toBe(1)
      expect(String(run.lines.at(-1)?.msg)).toMatch(/^usage: restore/)
    })

    it('restore lists the backups, and says when there is no such one or no second provider', async () => {
      const broken = '/backups/daily/1998-01-01T2200Z/manifest.json'
      storage.stored.set(broken, { bytes: Buffer.from('{"half'), signed: true })
      onTestFinished(() => void storage.stored.delete(broken))
      const [list, unknown, offsite] = await Promise.all([
        runCommand('restore', ['--list'], await env()),
        runCommand('restore', ['--from', 'daily/1999-01-01T2200Z', '--practice', alfa.slug], await env()),
        runCommand('restore', ['--list', '--offsite'], await env()),
      ])
      expect(list.stdout).toMatch(new RegExp(`^${DAILY}\t2026-\\S+\t2 clinics\tversion test$`, 'm'))
      expect(list.stdout).toMatch(/^daily\/1998-01-01T2200Z\tits manifest cannot be read$/m)
      expect(list.code).toBe(0)
      expect([unknown.code, offsite.code]).toEqual([1, 1])
      expect(said(offsite).at(-1)).toMatch(/second provider/)
    })

    it('restore refuses a database that is not empty, and fills an empty one, where the staff sign in again', async () => {
      const everything = async () =>
        runCommand('restore', ['--from', DAILY, '--everything'], await env(), `${identity}\n`)
      const refused = await everything()
      expect(refused.code).toBe(1)
      expect(said(refused).at(-1)).toMatch(/not empty/)
      expect((await settingsOf(beta)).body).toContain('Renamed since')

      await resetTestDatabase()
      const run = await everything()
      expect(said(run).at(-1)).toMatch(/everyone signs in anew/)
      expect(run.code).toBe(0)
      forgetPractice()
      expect((await settingsOf(alfa)).status).toBe(401)
      const signedIn = await call('/api/auth/sign-in/username', {
        method: 'POST',
        body: { username: `${beta.managerHandle}@${beta.slug}`, password: TEST_PASSWORD },
      })
      expect(signedIn.status).toBe(204)
      const names = await admin.query(`select name from "${beta.schema}".location`)
      expect(names.rows).not.toEqual([{ name: 'Renamed since' }])
    }, 60_000)

    it('restores everything that was backed up while a clinic was being set up, which can then be finished', async () => {
      const half = {
        slug: 'half',
        name: 'Half',
        managerHandle: 'dr.half',
        managerName: 'Dr Half',
        locationName: 'Main',
      }
      const provision = (password: string) =>
        provisionPractice({
          url: urls.migrator,
          input: provisionInput.parse(half),
          managerPassword: async () => password,
        })
      expect((await provision('short')).status).toBe('password-rejected')
      const at = new Date('2026-12-21T22:00:00Z')
      expect(await make(at)).toMatchObject({ status: 'made', practices: 2 })

      await resetTestDatabase()
      const manifest = await vault().manifest(backupName(at))
      if (!manifest) throw new Error('no manifest')
      const everything = { vault: vault(), name: backupName(at), manifest, identity, url: urls.migrator, log }
      expect(await restoreEverything(everything)).toEqual({
        status: 'restored',
        practices: 2,
        empty: [],
        switchedOff: [],
      })
      expect((await provision(TEST_PASSWORD)).status).toBe('provisioned')
    }, 60_000)

    it('leaves out a clinic that cannot be read, so the others have their backup, and says so again when it is restored', async () => {
      // A restore of the one was cut off with its records aside; that of the other while it waited.
      await admin.query(`alter schema "${alfa.schema}" rename to "gone"`)
      await admin.query(`comment on schema "${beta.schema}" is 'vetora:restore:active'`)
      await admin.query(`update control.practice set status = 'suspended' where slug = any($1)`, [
        [alfa.slug, beta.slug],
      ])
      const at = new Date('2027-02-03T22:00:00Z')
      const name = backupName(at)
      expect(await make(at)).toMatchObject({ status: 'made', unreadable: [alfa.schema] })
      expect(stored(`/backups/${name}/manifest.json`)).toBeDefined()
      expect(paths('/backups/monthly/2027-02')).toEqual([])
      await dropped(['gone'])

      await resetTestDatabase()
      const manifest = await vault().manifest(name)
      if (!manifest) throw new Error('no manifest')
      expect(
        await restoreEverything({ vault: vault(), name, manifest, identity, url: urls.migrator, log }),
      ).toMatchObject({ status: 'restored', empty: [alfa.slug], switchedOff: [alfa.slug] })
      expect(await statusOf(beta)).toBe('active')
    }, 60_000)

    it('makes no backup when not one clinic can be read', async () => {
      const schemas = (await admin.query('select schema_name as name from control.practice')).rows
      for (const { name } of schemas) await admin.query(`alter schema "${name}" rename to "x${name}"`)
      const puts = storage.puts
      await expect(make(new Date('2027-02-04T22:00:00Z'))).rejects.toThrow()
      expect(storage.puts).toBe(puts)
      await dropped(schemas.map(({ name }) => `x${name}`))
    })

    it('makes nothing of a database without a clinic, which would look like the newest backup', async () => {
      await resetTestDatabase()
      const puts = storage.puts
      expect(await make(new Date('2027-01-05T22:00:00Z'))).toEqual({ status: 'no-practices' })
      await migrate({ url: urls.migrator })
      expect(await make(new Date('2027-01-05T22:00:00Z'))).toEqual({ status: 'no-practices' })
      expect(storage.puts).toBe(puts)
    })

    it('leaves the database empty when everything does not come back', async () => {
      await resetTestDatabase()
      const manifest = await vault().manifest(DAILY)
      if (!manifest) throw new Error('no manifest')
      manifest.practices[1] = { ...(manifest.practices[1] as Manifest['practices'][number]), rows: { location: 9 } }
      await expect(
        restoreEverything({ vault: vault(), name: DAILY, manifest, identity, url: urls.migrator, log }),
      ).rejects.toThrow('other rows')
      expect(await schemasLike('p\\_%')).toEqual([])
      expect(await schemasLike('control')).toEqual([])
    })
  })
})
