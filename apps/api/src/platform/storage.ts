import { FILE_LINK_SECONDS } from '@vetora/contracts'
import { AwsClient } from 'aws4fetch'
import { loadConfig } from './config.js'
import { practiceContext } from './request-context.js'

/**
 * The object storage where the bytes of files live (spec 0001, "File storage"; #87): one private bucket per
 * environment, a folder per practice, written by the API and read by a link signed for a few minutes. A key holds ids
 * only, so neither an address nor the storage's own log names a person.
 */

/** The storage refused, or did not answer in time: the file does not count as stored or read, and may be asked for again. */
export class StorageUnavailable extends Error {}

/** Longer than 20 MB takes inside a data centre, shorter than anyone waits for a transaction. */
const STORE_WITHIN_MS = 20_000
/** Far longer than half a megabyte takes; a page waits for it. */
const READ_WITHIN_MS = 5_000

let client: AwsClient | undefined
function storage() {
  const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = loadConfig()
  client ??= new AwsClient({
    accessKeyId: S3_ACCESS_KEY_ID,
    secretAccessKey: S3_SECRET_ACCESS_KEY,
    region: S3_REGION,
    service: 's3',
    retries: 0,
  })
  return { client, at: (key: string) => new URL(`${S3_ENDPOINT.replace(/\/$/, '')}/${S3_BUCKET}/${key}`) }
}

/** The hash of some bytes, as the storage checks it and a row keeps it. */
export const sha256Of = async (bytes: Uint8Array<ArrayBuffer>) =>
  Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex')

type StoredObject = { key: string; bytes: Uint8Array<ArrayBuffer>; contentType: string; sha256: string }

/**
 * Store an object, its hash checked by the storage; the same key again is written over. The signal goes to `fetch`
 * itself: inside a `Request`, as `AwsClient.fetch` would pass it on, it is lost to the garbage collector and never
 * fires, and a transaction is waiting for this answer.
 */
export async function storeObject(
  { key, bytes, contentType, sha256 }: StoredObject,
  withinMs = STORE_WITHIN_MS,
): Promise<void> {
  const { client, at } = storage()
  const url = at(key)
  let failure: unknown
  const { headers } = await client.sign(url, {
    method: 'PUT',
    body: bytes,
    headers: { 'content-type': contentType, 'x-amz-content-sha256': sha256 },
  })
  const signal = AbortSignal.timeout(withinMs)
  const answer = await fetch(url, { method: 'PUT', body: bytes, headers, signal }).catch((error: unknown) => {
    failure = error
    return undefined
  })
  await answer?.body?.cancel()
  if (answer?.ok) return
  practiceContext().log.error(
    { status: answer?.status, cause: failure instanceof Error ? failure.name : undefined },
    'a file could not be stored',
  )
  throw new StorageUnavailable('the object storage did not take the file')
}

/** The bytes of an object, for what the API hands on itself (a logo on a document). */
export async function readObject(key: string): Promise<Uint8Array<ArrayBuffer>> {
  const { client, at } = storage()
  const url = at(key)
  const { headers } = await client.sign(url)
  let failure: unknown
  const answer = await fetch(url, { headers, signal: AbortSignal.timeout(READ_WITHIN_MS) })
    .then(async (response) => ({ status: response.status, bytes: new Uint8Array(await response.arrayBuffer()) }))
    .catch((error: unknown) => {
      failure = error
      return undefined
    })
  if (answer?.status === 200) return answer.bytes
  practiceContext().log.error(
    { status: answer?.status, cause: failure instanceof Error ? failure.name : undefined },
    'a file could not be read',
  )
  throw new StorageUnavailable('the object storage did not give the file')
}

/** A link that shows the object in the browser and stops working after five minutes; no copy stays on the computer. */
export async function linkToObject(key: string): Promise<{ url: string; expiresAt: Date }> {
  const { client, at } = storage()
  const url = at(key)
  url.searchParams.set('X-Amz-Expires', String(FILE_LINK_SECONDS))
  url.searchParams.set('response-content-disposition', 'inline')
  url.searchParams.set('response-cache-control', 'private, no-store')
  const signedAt = Date.now()
  const signed = await client.sign(url, { aws: { signQuery: true } })
  return { url: signed.url, expiresAt: new Date(signedAt + FILE_LINK_SECONDS * 1000) }
}
