import { z } from 'zod'

/** How a medicine is given. */
export const MEDICINE_ROUTES = [
  'oral',
  'subcutaneous',
  'intramuscular',
  'intravenous',
  'topical',
  'eye',
  'ear',
] as const
export const MedicineRoute = z.enum(MEDICINE_ROUTES)
export type MedicineRoute = z.infer<typeof MedicineRoute>
