import { createFileRoute, redirect } from '@tanstack/react-router'
import { api } from '../api/client'
import { LockPage } from '../pages/LockPage'

/**
 * The lock screen (#103). Opening it locks the computer, whoever leads here: the rail's Lock, the minutes with nobody
 * there, a copied address. `?heard=true` when it is locked already, by another tab or an answer of the API's.
 */
export const Route = createFileRoute('/locked')({
  validateSearch: (search: Record<string, unknown>): { heard?: true } =>
    search.heard === true || search.heard === 'true' ? { heard: true } : {},
  beforeLoad: async ({ search }) => {
    if (search.heard) return
    const { response } = await api.PUT('/api/lock')
    if (response.status === 401) throw redirect({ to: '/sign-in' })
    if (!response.ok) throw new Error(`the lock answered ${response.status}`)
  },
  component: LockPage,
})
