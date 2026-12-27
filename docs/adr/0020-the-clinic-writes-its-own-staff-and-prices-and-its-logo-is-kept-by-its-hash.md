---
status: accepted
date: 2026-12-27
---

# The clinic writes its own staff through the API, and its logo is kept by its hash

Until feature 15 the staff, the prices and the clinic's details were written by commands on the server, as the migrator. The staff screen needs the API to write a login, its membership and its `staff_member` row, and the last is in the practice's schema, which only the practice's role reaches. So, amending spec 0002 ("Staff", "Practice settings"):

- **The practice's row goes last to commit.** Within the request's transaction the `staff_member` row is written as the practice's role with the manager as the actor, so the audit log names them (IN-1). The login and the membership are written by `vetora_app` on a connection of its own before that transaction commits. If the last commit fails, the login and membership are ahead of the mirror, and saving again brings them level. A staff route holds two connections of the pool at once, so only two of them run at a time. The other order could leave somebody named in the practice who cannot sign in.
- **A closed login is a banned one**, in Better Auth's word: it is refused at sign in, its sessions end, and `staff_member.active` is false. The membership keeps its roles for when it is opened again.
- **What a manager does to a login is logged with ids**, since the control schema has no audit log: a reset password, an unlocked login, a removed phone.
- **The first password is made by the API**, twelve letters and digits without look alikes, and leaves in the answer to the manager once. `control.user.temporary_password` is true until its person replaces it.
- **The logo is a file in the storage under the hash of its bytes**, and `practice_settings` keeps the hash. An issued document's contents name the hash, so a new logo makes a new document and an old one is not lost. The API reads the bytes and hands them to the renderer, which reaches no network. PNG and JPEG alone, told by their first bytes: an SVG can carry scripts.
- **A branch is added whole**: its row, its Store and its first room, under the names provisioning gives them.
- **The price list is edited by its version** (`If-Match`) like every shared record. `load-services` and `load-products` stay, for a new practice's first list.
