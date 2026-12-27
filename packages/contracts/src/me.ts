import { z } from 'zod'
import { StaffRole } from './staff.js'

/** The three interface languages (spec 0001, "Translations"). */
export const Language = z.enum(['az', 'ru', 'en'])
export type Language = z.infer<typeof Language>

/** The shortest and the longest password a login may have (spec #18). */
export const MIN_PASSWORD_LENGTH = 10
export const MAX_PASSWORD_LENGTH = 128

/** A password already there, typed again before a login changes; only the login tells whether it is right. */
export const OwnPassword = z.string().min(1).max(200)

/**
 * What a person who signed in does before anything else: `choosePassword` when somebody else made theirs (ADR 0020),
 * `setUpTwoFactor` when a manager has no authenticator app (ADR 0019).
 */
export const FirstThing = z.enum(['choosePassword', 'setUpTwoFactor'])
export type FirstThing = z.infer<typeof FirstThing>

/**
 * GET /api/me response: who is at the computer, who signed in or who unlocked it with a PIN since, their practice with their roles, and its locations (spec #18, story 27).
 * The web app builds every practice path and the location header from it, never from Better Auth's active
 * organization.
 */
export const Me = z.object({
  /** The login's id, which is also the person's staff_member id in their practice. */
  id: z.uuid(),
  displayName: z.string(),
  /** The interface language saved to the login, which follows the person to any computer. */
  language: Language,
  practice: z.object({
    id: z.uuid(),
    /** The practice's display name, from its settings. */
    name: z.string(),
    /** The practice code staff sign in with (Clinic code on screen). */
    code: z.string(),
    /**
     * The person's roles in it, from their membership, as they count now: a manager's own role only in a session a
     * code was given to, and never after a PIN (ADR 0019). None for a manager with no other role who still has to
     * set the code up.
     */
    roles: z.array(StaffRole),
    /** The IANA time zone the practice's clock and days are in (`Asia/Baku`): every instant is shown in it. */
    timeZone: z.string(),
    /** After so many minutes with nobody at it, a computer locks (#103). */
    lockAfterMinutes: z.int(),
  }),
  /** What comes before every page, or null. */
  mustDo: FirstThing.nullable(),
  /** They sign in with a code of their authenticator app. */
  twoFactor: z.boolean(),
  /** They have a PIN, so the computer can be locked and opened by them. */
  hasPin: z.boolean(),
  /** They signed in themselves, with their password: false for who unlocked the computer with a PIN. */
  signedInThemselves: z.boolean(),
  /** The practice's active locations, the default one first and marked. */
  locations: z.array(z.object({ id: z.uuid(), name: z.string(), isDefault: z.boolean() })),
})
export type Me = z.infer<typeof Me>

/** PUT /api/me/language request: the language to save to the login. */
export const LanguageUpdate = z.object({ language: Language })
export type LanguageUpdate = z.infer<typeof LanguageUpdate>

/** PUT /api/me/password request: the present password and the one the person chose, which is another. */
export const PasswordChange = z
  .object({
    current: OwnPassword,
    password: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
  })
  .refine(({ current, password }) => current !== password, { path: ['password'], error: 'samePassword' })
export type PasswordChange = z.infer<typeof PasswordChange>

/** One digit repeated, or a run up or down: what somebody else would try first. */
const isObviousPin = (pin: string) =>
  /^(\d)\1+$/.test(pin) || '01234567890'.includes(pin) || '09876543210'.includes(pin)

/** A PIN: 4 to 6 digits, none of the first ones somebody would try. */
export const Pin = z
  .string()
  .regex(/^\d{4,6}$/, 'pin')
  .refine((pin) => !isObviousPin(pin), 'obviousPin')

/** PUT /api/me/pin request: the person's PIN, a first one or another, with their password. */
export const PinChange = z.object({ password: OwnPassword, pin: Pin })
export type PinChange = z.infer<typeof PinChange>
