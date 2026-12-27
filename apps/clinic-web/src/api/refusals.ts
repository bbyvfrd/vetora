/** What a 409 names (docs/practice-routes.md): each field with why, in the order the API checked them. */
export type Refusal = { path: (string | number)[]; code?: string }

/** The refusals an error's problem details carry; none for any other answer. */
export const refusalsOf = (error: unknown): Refusal[] => (error as { errors?: Refusal[] } | undefined)?.errors ?? []
