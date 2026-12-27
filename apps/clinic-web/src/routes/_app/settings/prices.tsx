import { createFileRoute } from '@tanstack/react-router'
import { PriceListPage } from '../../../pages/PriceListPage'

export const Route = createFileRoute('/_app/settings/prices')({ component: PriceListPage })
