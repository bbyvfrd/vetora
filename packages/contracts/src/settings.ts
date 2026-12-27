import { z } from 'zod'
import { normalisePhone, Phone } from './phone.js'
import { PracticePath } from './practice.js'

/** The clinic as its manager keeps it (spec #100, stories 8 to 10; #104): its details, its logo and its branches. */

/** The images a logo may be (ADR 0020): a photo or a drawing, never an SVG, which can carry scripts. */
export const LOGO_TYPES = ['image/png', 'image/jpeg'] as const
export type LogoType = (typeof LOGO_TYPES)[number]

export const LOGO_MAX_KB = 500
export const LOGO_MAX_BYTES = LOGO_MAX_KB * 1024

/** After how many minutes with nobody at it a shared computer may lock (ADR 0019). */
export const LOCK_MINUTES = [5, 10, 15, 30] as const

/** A line of text that may be left out: blank is none. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((text) => text || null)
    .nullable()

/** A phone that may be left out, kept in E.164. */
const OptionalPhone = Phone.transform((text) => normalisePhone(text) ?? null).nullable()

/** A logo's image as a page and a sheet show it: its bytes in a `data:` address. */
export const LogoImage = z.string().regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/)

/** PUT /api/p/{practiceId}/settings request: the clinic's details, all of them. */
export const ClinicChange = z.object({
  /** What clients see, on every document. */
  displayName: z.string().trim().min(1).max(120),
  legalName: z.string().trim().min(1).max(200),
  /** Printed for a branch without its own. */
  address: optionalText(300),
  phone: OptionalPhone,
  /** VÖEN, ten digits. */
  taxId: z
    .string()
    .regex(/^\d{10}$/)
    .nullable(),
  lockAfterMinutes: z.int().refine((minutes) => (LOCK_MINUTES as readonly number[]).includes(minutes)),
})
export type ClinicChange = z.infer<typeof ClinicChange>

/** PUT /api/p/{practiceId}/locations/{locationId} request, and that of its `/details`. */
export const BranchInput = z.object({
  name: z.string().trim().min(1).max(120),
  address: optionalText(300),
  phone: OptionalPhone,
})
export type BranchInput = z.infer<typeof BranchInput>

/** The path of a branch: a new one's id is a UUID v7 the client generates. */
export const NewBranchPath = PracticePath.extend({ locationId: z.uuidv7() })
export const BranchPath = PracticePath.extend({ locationId: z.uuid() })

export const Branch = z.object({
  id: z.uuid(),
  name: z.string(),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  isDefault: z.boolean(),
  /** What the next change sends back in `If-Match`. */
  version: z.int().positive(),
})
export type Branch = z.infer<typeof Branch>

/** GET /api/p/{practiceId}/settings response, and what every change to them answers. */
export const ClinicSettings = z.object({
  displayName: z.string(),
  legalName: z.string(),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  taxId: z.string().nullable(),
  lockAfterMinutes: z.int().positive(),
  /** What the next change of the details sends back in `If-Match`. */
  version: z.int().positive(),
  /** Tells one logo from another; null for none. */
  logoHash: z.string().nullable(),
  /** The branches in use, the default one first. */
  branches: z.array(Branch),
})
export type ClinicSettings = z.infer<typeof ClinicSettings>

/** PUT /api/p/{practiceId}/settings/logo request, sent as a form. */
export const NewLogo = z.object({ file: z.file().meta({ type: 'string', format: 'binary' }) })
export type NewLogo = z.infer<typeof NewLogo>

/** GET /api/p/{practiceId}/settings/logo response. */
export const Logo = z.object({ logo: LogoImage.nullable() })
export type Logo = z.infer<typeof Logo>
