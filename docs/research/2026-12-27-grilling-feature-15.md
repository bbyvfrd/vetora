# Grilling feature 15: practice settings

What the `/grill-with-docs` session of 2026-12-27 decided about feature 15. Jeff asked for the roadmap to be built without stopping for approval (2026-12-25), so each question was answered with its recommendation and logged for him to change. Its inputs were ADR 0008, spec 0001 (Auth details), spec 0002 (staff, price list), `docs/domain.md` (§3, OPEN-4), the design system's SettingsPage, Better Auth 1.7.12's two factor plugin as installed, and the code on `main`. What it changes in the specs is ADR 0019 and ADR 0020.

## Facts

- **Better Auth's two factor plugin** checks the password first, deletes the session that made, and sets a cookie of ten minutes; the code then makes the session. It gives ten recovery codes, each good once, and locks a login's codes for 15 minutes after ten wrong ones. It says nothing on a session about how it was signed in to.
- **It cannot replace a phone in one step**: the old secret is removed before a new one is made.
- **The platform admin has no login**: everything the admin does is a command on the server.
- **Better Auth has no PIN**, and no way for one session to act as several people.
- **Staff rows are written by commands only**, as the migrator; the practice role may already insert and update them.
- **An issued invoice's line keeps its own price**, so a changed price touches no invoice.
- **`practice_settings` has no logo**, and the renderer reaches no network.

## Decisions

- **The code**: a manager signs in with the password and then the code of an authenticator app. The session remembers that it was. **The manager role counts only in such a session**: everywhere else a manager has their other roles. A manager who has not set the app up is asked to before anything else.
- **Recovery**: ten recovery codes, shown once when the app is set up, each good for one sign in; another manager can remove a lost phone from the staff screen; with no other manager, a command on the server does.
- **Only managers** use the code. Everybody else signs in as before.
- **A person's own password** is changed on their profile, with the present one. It signs them out everywhere else.
- **Staff**: a manager adds a person with a name, a username and roles. The app makes the first password and shows it once; the person chooses their own at the first sign in. A manager can change the name and the roles, reset the password, unlock the login, remove the phone, and close a login. A closed login signs in nowhere and keeps its name on everything it wrote; it can be opened again.
- **A manager never closes their own login or takes the manager role from themselves**, so a practice always has one.
- **PIN switching**: a person sets a PIN of 4 to 6 digits on their profile. The computer locks when it is left alone, or by the Lock button; the lock screen shows the people who have a PIN, and who enters theirs goes on working as themselves on the same session. Five wrong PINs lock that PIN for 15 minutes. Nobody who has unlocked with a PIN carries the manager role; who needs it signs in.
- **When it locks**: after 10 minutes, which the manager can change, and only on a session whose own person has a PIN, so that nobody without one is left outside.
- **Sessions stay 12 hours.** The first person of the day signs in with a password, everybody else with a PIN. "Keep me signed in" is left out.
- **Clinic details**: the name clients see, the legal name, phone, address, tax number and a logo, printed on every document from then on; what was issued stays as it was. The logo is a PNG or a JPEG of up to 500 KB.
- **Branches**: the manager edits a branch's name, address and phone and adds one, which starts with its Store and its first room like the first.
- **The price list**: services with their names in three languages, category and price. A service no longer offered is taken off the list, never deleted. The same for products, with their doses for each species, minimum stock and the rest of what `load-products` loads. The stock unit and whether it is controlled stay as they are once a product is in use.
- **Where**: a Settings place in the rail, for the manager alone, with a tab for each: Clinic, Staff, Price list, Products. The rooms and the protocols stay beside the pages they serve.

## Left out, and why

- **Closing a branch or a stock place**: what happens to the stock and bookings in it is a feature of its own.
- **Languages, the time zone, the currency and the time limit for late entries**: set when the practice is opened.
- **What each role may do** is not edited by the clinic: OPEN-4's interim answer stands, one table in the code.
- **Importing a price list from a file**: feature 16.
- **A code for everybody**, and codes by SMS.

## Tickets

1. **A manager signs in with a code**, with recovery, and everybody changes their own password.
2. **The staff screen.**
3. **PIN switching and the lock.**
4. **Clinic details, the logo and branches.**
5. **The price list.**
6. **Products and their doses.**
