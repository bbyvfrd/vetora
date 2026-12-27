import type { paths } from '@vetora/contracts'
import createClient from 'openapi-fetch'

/**
 * The typed API client (spec 0001, "Contracts"): paths come from the generated OpenAPI types, same origin. The origin
 * is spelled out rather than '' so the client also runs where nothing resolves a relative URL: the DOM tests.
 */
export const api = createClient<paths>({ baseUrl: window.location.origin })

let unauthorized: (() => void) | undefined
let locked: (() => void) | undefined
let refused: (() => void) | undefined

/**
 * Hear every 401 a vetora route answers (spec #18: any 401 from the API leads to the sign in page); Better Auth's own
 * routes are left out, since a refused sign in answers 401 too. One listener at a time, the router's (src/router.ts).
 */
export function whenUnauthorized(listener: () => void): void {
  unauthorized = listener
}

/** Hear every 423: the computer was locked, here or in another tab (#103). One listener at a time, the router's. */
export function whenLocked(listener: () => void): void {
  locked = listener
}

/** Hear every 403 a practice route answers: the person's roles are not what the page thinks. One listener, the router's. */
export function whenRefused(listener: () => void): void {
  refused = listener
}

api.use({
  onResponse({ request, response }) {
    const { pathname } = new URL(request.url)
    if (response.status === 401 && !pathname.startsWith('/api/auth/')) unauthorized?.()
    if (response.status === 403 && pathname.startsWith('/api/p/')) refused?.()
    if (response.status === 423) locked?.()
    return undefined
  },
})
