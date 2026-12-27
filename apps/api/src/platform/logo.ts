import { LOGO_TYPES, type LogoType } from '@vetora/contracts'
import { practiceSettings } from './db/platform-tables.js'
import { typeOfFile } from './files.js'
import { practiceContext } from './request-context.js'
import { readObject, sha256Of, storeObject } from './storage.js'

/**
 * The clinic's logo (#104; ADR 0020): a file in the storage under the hash of its bytes, which the settings name. It is
 * never written over, so a document that names an old one still means it.
 */

const keyOf = (hash: string) => `${practiceContext().practice.id}/logo-${hash}`

/** Whether the bytes are an image a logo may be, whatever the file's name says. */
export async function logoTypeOf(sent: Blob): Promise<LogoType | undefined> {
  const type = await typeOfFile(sent)
  return LOGO_TYPES.find((allowed) => allowed === type)
}

/** Print the logo on documents from now on, in place of any other. */
export async function setLogo(sent: Blob, contentType: LogoType): Promise<void> {
  const bytes = new Uint8Array(await sent.arrayBuffer())
  const hash = await sha256Of(bytes)
  await practiceContext().db.update(practiceSettings).set({ logoHash: hash })
  // The bytes after the row, so a storage that fails takes it back.
  await storeObject({ key: keyOf(hash), bytes, contentType, sha256: hash })
}

/** Print the name alone; the file stays for the documents that name it. */
export async function removeLogo(): Promise<void> {
  await practiceContext().db.update(practiceSettings).set({ logoHash: null })
}

/** The logo with this hash as an image a page or the renderer can show without asking anybody else; null for none. */
export async function readLogo(hash: string | null): Promise<string | null> {
  if (!hash) return null
  const bytes = await readObject(keyOf(hash))
  return `data:${await logoTypeOf(new Blob([bytes]))};base64,${Buffer.from(bytes).toString('base64')}`
}
