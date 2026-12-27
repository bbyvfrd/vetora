import { loginCommand } from './login-command.js'
import { unlockLogin } from './modules/identity-access/index.js'

/**
 * `unlock-login`: frees a username the sign in lock holds at once, so a staff member locked out by five wrong
 * passwords works again before the 15 minutes pass (spec #18, "Commands"; #20; story 17), through the staff service; a
 * manager has a button for it on the Staff page (#102). Locally
 * `pnpm --filter @vetora/api unlock-login -- --practice alfa --handle dr.leyla`; on a server
 * `node apps/api/dist/unlock-login.js …` through `kamal app exec`. The lock counts any username, so this frees one
 * whether a login has it or not.
 *
 * Exit codes: 0 the username is free (it was locked or counting failures, or it was not), 1 an argument is invalid or
 * the run did not complete.
 */
process.exitCode = await loginCommand({
  command: 'unlock-login',
  run: async (input, log) => {
    const outcome = await unlockLogin(input)
    if (outcome.status === 'unlocked') log.info('login unlocked')
    else log.info('this username was not locked; nothing changed')
    return 0
  },
})
