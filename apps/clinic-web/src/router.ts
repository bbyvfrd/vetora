import type { QueryClient } from '@tanstack/react-query'
import { createRouter, type RouterHistory } from '@tanstack/react-router'
import { whenLocked, whenRefused, whenUnauthorized } from './api/client'
import { PageFailed } from './pages/PageFailed'
import { routeTree } from './routeTree.gen'
import { meQuery } from './session'

/**
 * The app's router, as main.tsx and the DOM tests make it: the route tree with the query client in its context (the
 * shell's guard reads `/api/me` through it), and the session's end handled once for every request. A 401 from a vetora
 * route after the person was signed in means the session has ended: what was cached for them goes, and the sign in
 * page says so (error.session). A 401 before anyone signed in is the guard's to answer, with no message. A 423 means
 * the computer was locked meanwhile, and leads to the lock screen (#103). A 403 may mean that a
 * manager changed the person's roles while they worked: who they are is asked again, and a page no longer theirs left.
 */
export function createAppRouter(queryClient: QueryClient, history?: RouterHistory) {
  const router = createRouter({
    routeTree,
    context: { queryClient },
    defaultErrorComponent: PageFailed,
    ...(history ? { history } : {}),
  })
  whenUnauthorized(() => {
    if (queryClient.getQueryData(meQuery.queryKey) === undefined) return
    queryClient.clear()
    void router.navigate({ to: '/sign-in', search: { ended: true } })
  })
  whenLocked(() => {
    if (router.state.location.pathname === '/locked') return
    void router.navigate({ to: '/locked', search: { heard: true }, replace: true })
  })
  whenRefused(async () => {
    const before = queryClient.getQueryData(meQuery.queryKey)
    if (!before) return
    await queryClient.refetchQueries({ queryKey: meQuery.queryKey }, { cancelRefetch: false })
    if (queryClient.getQueryData(meQuery.queryKey) !== before) void router.invalidate()
  })
  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>
  }
}
