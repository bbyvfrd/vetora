import { createFileRoute } from '@tanstack/react-router'
import { ChoosePasswordPage } from '../pages/ChoosePasswordPage'
import { requireSession } from '../session-guard'

/** Before anything else for a person whose password the manager made (#102). */
export const Route = createFileRoute('/choose-password')({
  beforeLoad: ({ context }) => requireSession(context.queryClient),
  component: ChoosePasswordPage,
})
