import { createFileRoute } from '@tanstack/react-router'
import { ClinicPage } from '../../../pages/ClinicPage'

export const Route = createFileRoute('/_app/settings/clinic')({ component: ClinicPage })
