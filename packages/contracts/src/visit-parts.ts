import { z } from 'zod'
import { PracticePath } from './practice.js'

/** The visit's path and the names of people, which the schemas of a visit and of its parts share. */

/** The path of a visit: its id, a UUID v7 the client generates when it starts the visit. */
export const VisitPath = PracticePath.extend({ visitId: z.uuidv7() })
export type VisitPath = z.infer<typeof VisitPath>

/** A staff member as a visit names them. */
export const StaffName = z.object({ id: z.uuid(), displayName: z.string() })

/** A client's name, as the clinic writes it: last name, first name, patronymic. */
export const ClientName = z.object({
  id: z.uuid(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  patronymic: z.string().nullable(),
})
