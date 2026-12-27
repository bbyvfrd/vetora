/**
 * Whether a stored row holds exactly what a request asks to write: such a request is a retry, and any other under the
 * same id asks for something else (docs/practice-routes.md, creates).
 * @public
 */
export const holds = <T extends object>(stored: T | undefined, asked: Partial<T>): boolean =>
  stored !== undefined && Object.entries(asked).every(([column, value]) => stored[column as keyof T] === value)
