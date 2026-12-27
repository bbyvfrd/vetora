import { createServer } from 'node:http'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { type PracticeContext, withPracticeContext } from './request-context.js'
import { StorageUnavailable, storeObject } from './storage.js'

it('gives up on a storage that takes the file and never answers, whatever the garbage collector does', async () => {
  setFlagsFromString('--expose_gc')
  const gc = runInNewContext('gc') as () => void
  const silent = createServer((request) => void request.resume())
  await new Promise<void>((done) => silent.listen(Number(new URL(process.env.S3_ENDPOINT ?? '').port), done))
  const error = vi.fn()
  const file = { key: 'a/b', bytes: new Uint8Array([1]), contentType: 'application/pdf', sha256: 'UNSIGNED-PAYLOAD' }
  const collecting = setInterval(gc, 50)
  try {
    const stored = withPracticeContext({ log: { error } } as unknown as PracticeContext, () => storeObject(file, 500))
    await expect(stored).rejects.toBeInstanceOf(StorageUnavailable)
    expect(error).toHaveBeenCalledWith(
      { status: undefined, err: expect.objectContaining({ cause: expect.objectContaining({ name: 'TimeoutError' }) }) },
      'a file could not be stored',
    )
  } finally {
    clearInterval(collecting)
    silent.closeAllConnections()
    silent.close()
  }
})
