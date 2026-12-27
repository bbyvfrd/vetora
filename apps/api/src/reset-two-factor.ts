import { loginCommand } from './login-command.js'
import { resetTwoFactor } from './modules/identity-access/index.js'

/**
 * `reset-two-factor`: the break glass (ADR 0019; #101). Takes the authenticator app off a manager who lost both the
 * phone and the recovery codes, when no other manager can do it on the Staff page, and ends every session of theirs.
 * Their next sign in asks for the password alone, and the app then has them set up another before anything else; when
 * the password is lost too, `reset-password` first. Make sure of who is asking before running it: whoever has the
 * password is the manager from then on. Locally
 * `pnpm --filter @vetora/api reset-two-factor -- --practice alfa --handle dr.aliyeva`; on a server
 * `node apps/api/dist/reset-two-factor.js …` through `kamal app exec`.
 *
 * Exit codes: 0 the login has no authenticator app now, 1 an argument is invalid, no login has the handle at that
 * practice, or the run did not complete.
 */
process.exitCode = await loginCommand({
  command: 'reset-two-factor',
  run: async (input, log) => {
    const outcome = await resetTwoFactor(input)
    if (outcome.status === 'no-login') {
      log.fatal({ practiceCode: input.practiceCode }, 'no login has this handle at this practice; nothing changed')
      return 1
    }
    log.info(
      outcome.status === 'removed'
        ? 'authenticator app removed, sessions ended'
        : 'this login had no authenticator app; its sessions ended',
    )
    return 0
  },
})
