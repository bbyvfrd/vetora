/** The Azerbaijani letters as the Latin ones a person in a hurry types for them, and Russian ё as е. */
const LETTERS: Record<string, string> = { ə: 'e', ğ: 'g', ı: 'i', ö: 'o', ü: 'u', ç: 'c', ş: 's', ё: 'е' }

/**
 * A text as two lists are matched by it (spec #108): the case, the spaces and those letters do not count, as a search
 * in the clinic does not count them.
 */
export const folded = (text: string): string =>
  text
    .normalize('NFC')
    .replace(/[İIı]/g, 'i')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/[əğıöüçşё]/g, (letter) => LETTERS[letter] ?? letter)
