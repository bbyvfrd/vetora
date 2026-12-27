/** Blank text is no value: the optional fields send null, as the API stores them. */
export const blankToNull = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? null : value)
