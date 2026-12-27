import { z } from 'zod'
import { Language, OwnPassword } from './me.js'

/**
 * POST /api/auth/sign-in/username request: one of the Better Auth routes the API lets through (spec #18,
 * "Allowlist"). Only these two fields reach Better Auth, so no client can ask for a longer session.
 */
export const SignInRequest = z.object({
  /** `handle@practice-code`, which the sign in page joins from its Username and Clinic code fields. */
  username: z.string().min(1).max(200),
  password: z.string().min(1).max(200),
})
export type SignInRequest = z.infer<typeof SignInRequest>

/** GET /api/auth/get-session response: the signed in session and its login, or null without one. */
export const SessionResponse = z
  .object({
    session: z.object({
      id: z.uuid(),
      userId: z.uuid(),
      /** When the session ends, 12 hours after sign in, UTC, ISO 8601. */
      expiresAt: z.iso.datetime(),
    }),
    user: z.object({
      id: z.uuid(),
      name: z.string(),
      /** `handle@practice-code`. */
      username: z.string(),
      language: Language,
    }),
  })
  .nullable()
export type SessionResponse = z.infer<typeof SessionResponse>

/** A code of the authenticator app, or a recovery code: what a person types, spaces and capitals as they come. */
export const SignInCode = z.string().trim().toLowerCase().min(1).max(40)

/** POST /api/auth/sign-in/code request: the second step of a manager's sign in (ADR 0019). */
export const SignInCodeRequest = z.object({ code: SignInCode })
export type SignInCodeRequest = z.infer<typeof SignInCodeRequest>

/**
 * POST /api/me/two-factor and /api/me/pin/remove request: the person's password alone, before an authenticator app is
 * set up, a new phone's too, or their PIN taken away.
 */
export const OwnPasswordCheck = z.object({ password: OwnPassword })
export type OwnPasswordCheck = z.infer<typeof OwnPasswordCheck>

/** POST /api/me/two-factor response: what the app is set up with, shown once and kept nowhere but in the app. */
export const TwoFactorSetup = z.object({
  /** The `otpauth://` address the app reads as a QR code. */
  uri: z.string(),
  /** The same secret to type by hand. */
  key: z.string(),
  /** Ten codes, each good for one sign in without the phone, once the set up is confirmed. */
  recoveryCodes: z.array(z.string()),
})
export type TwoFactorSetup = z.infer<typeof TwoFactorSetup>

/** POST /api/me/two-factor/confirm request: the first code the app shows. */
export const TwoFactorConfirm = z.object({ code: SignInCode })
export type TwoFactorConfirm = z.infer<typeof TwoFactorConfirm>
