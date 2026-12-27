---
status: accepted
date: 2026-12-27
---

# The manager role counts only in a session the code was given to

Spec 0001 requires two factor sign in of every manager and the platform admin, "enforced by a hook after sign in", and has a PIN unlock never carry the manager role. ADR 0008 moved both to feature 15, which "is not done until a manager cannot reach a manager only action without TOTP".

Both are one rule about who acts. So, amending spec 0001 ("Auth details"):

- **The session says how it was signed in to.** `control.session.two_factor` is true when the code of an authenticator app or a recovery code made it, and is written by vetora's hook on session creation, from the route that made it, or when the person confirms an app on the session they are in. Not `user.two_factor_enabled`: that says a phone was set up, and an older session would pass.
- **`actorOf()` drops the manager role** unless the session has it and its own person is the one who acts. A person who is a vet and a manager works on as a vet; one who is only a manager can do nothing. The permission matrix needs no second list of "manager only" actions.
- **The app asks for the set up first.** `/api/me` says what the person has to do before they go on, `choosePassword` or `setUpTwoFactor`, and the shell shows that and nothing else. A login with a password somebody else made is refused every practice route until it has its own.
- **Whoever unlocked acts.** `control.session.acting_user_id` is the person who unlocked with a PIN, and `locked_at` says the computer is locked, when every route but the lock screen's answers 423. The session stays the one that was signed in to and ends when it would have.
- **A PIN is checked by vetora** and kept as a hash like a password, in `control.staff_pin`. Wrong ones count in `sign_in_lock` under the login's id, as passwords do under the username. It is worth nothing without a session of the same practice.
- **The computer locks itself from the page**, which knows whether anybody is there; the server keeps only that it is locked. A closed page that comes back after the time asks for the PIN first.
- **A new phone waits beside the old one** until its first code is given, on a session a code was given to, so leaving half way costs nothing.
- **Recovery** has three steps: a recovery code; another manager; `reset-two-factor`, the break glass command. Each of the last two ends every session of the login.
- **The platform admin** has no login, so nothing of theirs needs a code; the plugin's `admin` role stays unused. When a login for them arrives, it comes with this rule.

Rejected: a code asked again at each manager only action. The spec had rejected it already, and a manager who signs in once a day would be asked all day.
