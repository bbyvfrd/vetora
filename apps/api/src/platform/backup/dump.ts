import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { Decrypter, Encrypter } from 'age-encryption'

/**
 * `pg_dump` and `pg_restore` of the database's own major version, joined to age (ADR 0023): a dump is encrypted as it
 * streams out of the one and decrypted as it streams into the other, so nothing readable is ever on the disk.
 */

/** A Postgres client program ended with an error; the message is its own first one, without what it quotes. */
export class ClientError extends Error {}

/** Start one of the two on a database; the password travels in its environment, where no process list shows it. */
function start(program: 'pg_dump' | 'pg_restore', url: string, args: string[], signal?: AbortSignal) {
  const address = new URL(url)
  const password = decodeURIComponent(address.password)
  address.password = ''
  const child = spawn(program, [`--dbname=${address}`, '--no-password', ...args], {
    env: { ...process.env, PGPASSWORD: password },
    stdio: ['pipe', 'pipe', 'pipe'],
    signal,
  })
  let said = ''
  child.stderr.setEncoding('utf8').on('data', (text: string) => {
    said = (said + text).slice(0, 10_000)
  })
  const ended = new Promise<void>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) return resolve()
      const first = said.split('\n').find((line) => line.includes('error:'))
      reject(
        new ClientError(`${program} ended with ${code}: ${first?.replace(/"[^"]*"?/g, '"…"') ?? 'it said nothing'}`),
      )
    })
  })
  // Awaited further down; until then a failure is no unhandled rejection.
  ended.catch(() => undefined)
  return { child, ended }
}

/** An encrypter to the operator's public key. */
export function encrypterTo(recipient: string): Encrypter {
  const encrypter = new Encrypter()
  encrypter.addRecipient(recipient)
  return encrypter
}

/** Dump `what` (`--schema=…`, `--extension=…`) as one snapshot sees it into an encrypted file; its size and hash. */
export async function dumpInto(
  path: string,
  { url, snapshot, what, recipient }: { url: string; snapshot: string; what: string[]; recipient: string },
): Promise<{ bytes: number; sha256: string }> {
  const { child, ended } = start('pg_dump', url, ['--format=custom', `--snapshot=${snapshot}`, ...what])
  child.stdin.end()
  const hash = createHash('sha256')
  let bytes = 0
  try {
    const encrypted = await encrypterTo(recipient).encrypt(Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>)
    await pipeline(
      Readable.fromWeb(encrypted as Parameters<typeof Readable.fromWeb>[0]),
      async function* (chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          hash.update(chunk)
          bytes += chunk.byteLength
          yield chunk
        }
      },
      createWriteStream(path, { mode: 0o600 }),
    )
    await ended
  } catch (error) {
    child.kill()
    throw error
  }
  return { bytes, sha256: hash.digest('hex') }
}

/** The private key opens nothing here: it is another backup's, or mistyped. */
export class WrongKey extends Error {}

/** A decrypter for what the operator typed. */
export function withIdentity(identity: string): Decrypter {
  const decrypter = new Decrypter()
  try {
    decrypter.addIdentity(identity.trim())
  } catch {
    throw new WrongKey('that is no private key of age: it starts with AGE-SECRET-KEY-')
  }
  return decrypter
}

/** Decrypt a dump to its end and keep nothing of it: the key opens it, and it is whole. */
export async function opens(path: string, decrypter: Decrypter): Promise<void> {
  const readable = await decrypted(path, decrypter)
  await readable.pipeTo(new WritableStream())
}

async function decrypted(path: string, decrypter: Decrypter): Promise<ReadableStream<Uint8Array>> {
  const file = Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>
  return decrypter.decrypt(file).catch((cause: unknown) => {
    throw new WrongKey('the private key does not open this backup', { cause })
  })
}

/** Restore an encrypted dump in one transaction: all of it, or nothing. */
export async function restoreFrom(
  path: string,
  { url, decrypter, signal }: { url: string; decrypter: Decrypter; signal?: AbortSignal },
): Promise<void> {
  const readable = await decrypted(path, decrypter)
  const { child, ended } = start('pg_restore', url, ['--single-transaction', '--exit-on-error'], signal)
  child.stdout.resume()
  try {
    await readable.pipeTo(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>)
  } catch (error) {
    child.kill()
    // When the program ended first, why it did says more than the pipe that broke.
    await ended
    throw error
  }
  await ended
}
