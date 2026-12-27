import { sha256Of } from '../platform/storage.js'

/**
 * What tells one preview of a list from another (ADR 0021): the rows sent, in the order of their fields, and what
 * would become of each. An import that carries another is of another list, or of a clinic that has changed since.
 */
export const previewKey = (preview: object): Promise<string> =>
  sha256Of(new TextEncoder().encode(JSON.stringify(preview)))
