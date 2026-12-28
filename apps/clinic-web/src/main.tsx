import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './i18n'
// The design system's stylesheet (tokens, components, Roboto), once; the app has no stylesheet of its own.
import '@vetora/ui/styles.css'
import { createAppRouter } from './router'
import { initErrorReporting, reportBroken } from './sentry'

// A change is tried even when the browser says it is offline: it then fails at once and the page says so, where
// TanStack Query would hold it back without a word and lose it with the tab.
const queryClient = new QueryClient({ defaultOptions: { mutations: { networkMode: 'always' } } })
const router = createAppRouter(queryClient)

void initErrorReporting()

const root = document.getElementById('root')
if (!root) throw new Error('The #root element is missing from index.html')

createRoot(root, reportBroken).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
)
