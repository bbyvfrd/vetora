import { createHash } from 'node:crypto'
import { createWriteStream, openAsBlob } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { openBucket } from '../bucket.js'
import type { BucketConfig } from '../config.js'
import { Manifest, manifestKey } from './manifest.js'

/** Far longer than a clinic's dump takes to a neighbouring region; nobody waits for it. */
const WITHIN_MS = 30 * 60_000

/** What an object's own content type was, on an encrypted copy of it. */
const TYPE_HEADER = 'x-amz-meta-type'

/** A storage did not do what a backup or a restore asked of it. */
export class VaultError extends Error {}

const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/**
 * A bucket as backups use it (ADR 0023): whole objects by key, checked by their hash. It has no way to delete: what is
 * old is deleted by the bucket's own rules.
 */
export type Vault = ReturnType<typeof openVault>

export function openVault(config: BucketConfig) {
  const bucket = openBucket(config)

  /** Ask the bucket; a 404 is an answer, any other refusal and silence are not. */
  async function ask(url: URL, init: { method?: string; headers?: Record<string, string>; body?: Blob } = {}) {
    const { headers } = await bucket.client.sign(url, { method: init.method, headers: init.headers })
    const signal = AbortSignal.timeout(WITHIN_MS)
    const doing = `${init.method ?? 'GET'} ${bucket.name}`
    const answer = await fetch(url, { ...init, headers, signal }).catch((cause: unknown) => {
      throw new VaultError(`${doing}: no answer`, { cause })
    })
    if (!answer.ok && answer.status !== 404) {
      await answer.body?.cancel()
      throw new VaultError(`${doing}: ${answer.status}`)
    }
    return answer
  }

  async function store(key: string, body: Blob, sha256: string, headers: Record<string, string>): Promise<void> {
    const answer = await ask(bucket.at(key), {
      method: 'PUT',
      headers: { ...headers, 'x-amz-content-sha256': sha256 },
      body,
    })
    await answer.body?.cancel()
    if (!answer.ok) throw new VaultError(`PUT ${bucket.name}: ${answer.status}`)
  }

  async function read(key: string) {
    const answer = await ask(bucket.at(key))
    if (answer.ok) return answer
    await answer.body?.cancel()
    throw new VaultError(`${bucket.name} has no ${key}`)
  }

  return {
    name: bucket.name,

    /** Store a file from the disk, its hash checked by the storage. */
    storeFile: async (key: string, path: string, sha256: string) => store(key, await openAsBlob(path), sha256, {}),

    /** Store some bytes of a type. */
    storeBytes: (key: string, bytes: Uint8Array<ArrayBuffer>, type: string) =>
      store(key, new Blob([bytes]), hashOf(bytes), { 'content-type': type }),

    /** Store the encrypted copy of an object, which remembers the type the object had. */
    storeCopy: (key: string, bytes: Uint8Array<ArrayBuffer>, type: string) =>
      store(key, new Blob([bytes]), hashOf(bytes), { [TYPE_HEADER]: type }),

    /** An object's bytes, and the type it had, or the type of what it is a copy of. */
    readBytes: async (key: string) => {
      const answer = await read(key)
      const type = answer.headers.get(TYPE_HEADER) ?? answer.headers.get('content-type') ?? 'application/octet-stream'
      return { bytes: new Uint8Array(await answer.arrayBuffer()), type }
    },

    /** Bring an object to the disk; refused when it is not the one the manifest names. */
    bringFile: async (key: string, path: string, sha256: string) => {
      const hash = createHash('sha256')
      const { body } = await read(key)
      if (!body) throw new VaultError(`${bucket.name} gave ${key} empty`)
      await pipeline(
        Readable.fromWeb(body),
        async function* (chunks: AsyncIterable<Uint8Array>) {
          for await (const chunk of chunks) {
            hash.update(chunk)
            yield chunk
          }
        },
        createWriteStream(path, { mode: 0o600 }),
      )
      if (hash.digest('hex') !== sha256) throw new VaultError(`${key} is not what its manifest says`)
    },

    /** The manifest of a backup, or undefined when there is none: the backup was not made, or never finished. */
    manifest: async (name: string): Promise<Manifest | undefined> => {
      const answer = await ask(bucket.at(manifestKey(name)))
      if (!answer.ok) {
        await answer.body?.cancel()
        return undefined
      }
      try {
        return Manifest.parse(await answer.json())
      } catch (cause) {
        throw new VaultError(`${bucket.name}: the manifest of ${name} cannot be read`, { cause })
      }
    },

    /** Every key under a prefix. */
    keys: async (prefix: string): Promise<string[]> => {
      const keys: string[] = []
      let next: string | undefined
      do {
        const url = bucket.at('')
        url.searchParams.set('list-type', '2')
        url.searchParams.set('prefix', prefix)
        if (next) url.searchParams.set('continuation-token', next)
        const answer = await ask(url)
        if (!answer.ok) throw new VaultError(`${bucket.name} is not there`)
        const text = await answer.text()
        // The keys are ids and dates, so nothing in them is escaped.
        for (const [, key] of text.matchAll(/<Key>([^<]+)<\/Key>/g)) if (key) keys.push(key)
        next = text.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1]
      } while (next)
      return keys
    },
  }
}
