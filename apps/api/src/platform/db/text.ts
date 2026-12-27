import { type SQL, type SQLWrapper, sql } from 'drizzle-orm'

/**
 * A name as it is searched: in small letters, the Azerbaijani letters as the Latin ones a person in a hurry types for
 * them ("memmedova" finds Məmmədova), and Russian ё as е. The dotted capital İ goes first: lower() would split it.
 */
const folded = (text: SQLWrapper) => sql`translate(lower(translate(${text}, 'İI', 'ii')), 'əğıöüçşё', 'egioucsе')`

/**
 * Whether a name holds a typed word, however either is written. position() and not like, whose wildcards a person
 * could type.
 * @public
 */
export const holdsWord = (name: SQLWrapper, word: string): SQL =>
  sql`position(${folded(sql`${word}::text`)} in ${folded(name)}) > 0`

/**
 * The words of a typed text that has a letter in it; undefined for a number.
 * @public
 */
export const wordsOf = (text: string): string[] | undefined =>
  /\p{L}/u.test(text) ? text.trim().split(/\s+/) : undefined
