import type { AppointmentStatus } from '@vetora/contracts'
import { appointmentBadge, Badge } from '@vetora/ui'
import { useTranslation } from 'react-i18next'

/** A state as the design system's components name it. */
export const drawnStatus = {
  unconfirmed: 'unconfirmed',
  confirmed: 'confirmed',
  waiting: 'waiting',
  in_progress: 'in-progress',
  completed: 'completed',
  cancelled: 'cancelled',
  no_show: 'no-show',
} as const satisfies Record<AppointmentStatus, Parameters<typeof appointmentBadge>[0]>

/** Where an appointment stands, in its colour, icon and word. */
export function AppointmentBadge({ status }: { status: AppointmentStatus }) {
  const { t } = useTranslation()
  return <Badge {...appointmentBadge(drawnStatus[status])}>{t(`appointment.status.${status}`)}</Badge>
}
