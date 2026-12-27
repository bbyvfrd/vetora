/** What a 409 names (docs/practice-routes.md): each field with why, in the order the API checked them. */
export type Refusal = { path: (string | number)[]; code?: string }

/** The refusals an error's problem details carry; none for any other answer. */
export const refusalsOf = (error: unknown): Refusal[] => (error as { errors?: Refusal[] } | undefined)?.errors ?? []

/** What a refusal's problem details are titled, for the few a page tells apart by it. */
export const titleOf = (error: unknown): string | undefined => (error as { title?: string } | undefined)?.title

/** The rule the database refused a change by (`vetora.*`). */
export const codeOf = (error: unknown): string | undefined => (error as { code?: string } | undefined)?.code
