import { loginCommand } from './login-command.js'
import { resetStaffPassword } from './modules/identity-access/index.js'
import { readPassword } from './platform/prompt.js'

/**
 * `reset-password`: replaces a staff member's password and ends every session they have open, so a forgotten or
 * leaked password is replaced in one step (spec #18, "Commands"; story 16), through the staff service; their PIN goes
 * with it. A manager does the same on the Staff page (#102). Locally
 * `pnpm --filter @vetora/api reset-password -- --practice alfa --handle dr.leyla`; on a server
 * `node apps/api/dist/reset-password.js …` through `kamal app exec`. The new password is asked at a hidden prompt, or
 * read from standard input when it is not a terminal (src/platform/prompt.ts); never an argument.
 *
 * Exit codes: 0 the password is replaced, 1 an argument or the password is invalid, no login has the handle at that
 * practice, or the run did not complete.
 */
process.exitCode = await loginCommand({
  command: 'reset-password',
  run: async (input, log) => {
    const outcome = await resetStaffPassword(input, () => readPassword('the new password'))
    switch (outcome.status) {
      case 'reset':
        log.info({ userId: outcome.userId, sessionsEnded: outcome.sessionsEnded }, 'password replaced, sessions ended')
        return 0
      case 'no-login':
        log.fatal({ practiceCode: input.practiceCode }, 'no login has this handle at this practice; nothing changed')
        return 1
      case 'password-rejected':
        log.fatal({ problem: outcome.problem }, 'the password needs 10 to 128 characters; nothing changed')
        return 1
    }
  },
})
