/**
 * Whether a stored row holds exactly what a request asks to write: such a request is a retry, and any other under the
 * same id asks for something else (docs/practice-routes.md, creates).
 * @public
 */
export const holds = <T extends object>(stored: T | undefined, asked: Partial<T>): boolean =>
  stored !== undefined && Object.entries(asked).every(([column, value]) => stored[column as keyof T] === value)

/**
 * A name as people read it: the spaces and the letter case do not count, nor whether an i has its dot (İçəri, IÇƏRI).
 * @public
 */
export const asRead = (name: string) => name.replace(/[İIı]/g, 'i').replace(/\s+/g, ' ').trim().toLowerCase()
