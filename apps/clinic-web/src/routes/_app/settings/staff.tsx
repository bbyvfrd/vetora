import { createFileRoute } from '@tanstack/react-router'
import { StaffPage } from '../../../pages/StaffPage'

export const Route = createFileRoute('/_app/settings/staff')({ component: StaffPage })
