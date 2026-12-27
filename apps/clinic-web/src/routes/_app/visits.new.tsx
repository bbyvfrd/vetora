import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { NewVisitPage } from '../../pages/NewVisitPage'

/** The patient whose page it was opened from, by id. A bad one is dropped. */
const Search = z.object({ patient: z.uuid().optional().catch(undefined) })

export const Route = createFileRoute('/_app/visits/new')({ validateSearch: Search, component: NewVisitPage })
