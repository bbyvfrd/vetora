# Grilling feature 11: bookings and waiting room

What the `/grill-with-docs` session of 2026-12-27 decided about feature 11. Jeff asked for the roadmap to be built without stopping for approval (2026-12-25), so each question was answered with its recommendation and logged for him to change. Its inputs were `docs/domain.md` (§2.2, §7.3, RS-1, RS-2, SC-1), spec 0002 (Scheduling and Resources, State machines, Value sourcing), spec 0001 (Live updates), the design system's Schedule, and the visit code on `main`. What it changes in spec 0002 is ADR 0015.

## Decisions

- **The Schedule** is a page of its own: a day by vet or a week of one vet. An appointment is booked for a registered patient: the phone finds the client as New visit does, or registers them, then the type, the vet, the day, the time, the reason.
- **The type sets the length and what is taken** (RS-2). The length is never typed. Six types come with the product: Consultation (30 minutes), Vaccination (15), Follow-up visit (15), Procedure (60), Surgery (120), and House call (60, only the vet). The manager changes a type's length, whether it takes a room, and whether it is offered; appointments already booked keep what they had.
- **Rooms** are named by the manager. A clinic starts with one, called 1. When a booking needs a room and none is chosen, the first free one is taken, so a clinic with one room never thinks about it.
- **Double booking is impossible** (RS-1): the vet and the room are claims on one table with an exclusion constraint. The form says who or what is taken. A vet is one person across branches, so their claims are too.
- **States** are the design system's seven. A booking starts unconfirmed. Confirm, reschedule, cancel and no-show are done from the appointment. A no-show can only be said once its time has come.
- **Check in** makes an arrival. A booked one moves its appointment to Waiting; a walk-in or an emergency has none (SC-1). The Queue shows emergencies first, then who came first, with whom they wait for and how long they have waited.
- **The home page becomes Today**: the Queue and the appointments still to come side by side, then the day's visits.
- **A visit starts from its arrival**: the reason given at booking or at the door is already in the note. A house call starts from its appointment. Completing the visit completes the arrival and the appointment; cancelling it puts them back in the Queue.
- **Leaving without being seen, or checked in by mistake**, takes the arrival out of the Queue and puts its appointment back to Confirmed, to be rescheduled, cancelled or marked a no-show.
- **The weight** is taken from the Queue, before the visit, and the visit shows it as its own.
- **Live updates** replace polling where the Queue and the Schedule are open: the server says that something changed, the page asks again. While the connection is down the page says so and asks every 30 seconds.
- **Who**: every role but the groomer sees the Schedule and the Queue and books and checks in; a groomer's own bookings come with feature 23. A vet starts the visit. The manager sets up rooms and types.

## Left out, and why

- **Working hours and days off**: the model has none, and the pilot has few vets. The Schedule shows 8:00 to 20:00, longer when something is booked outside it.
- **A length changed for one appointment**: RS-2 makes the type decide. Procedure and Surgery cover the long ones.
- **SMS reminders**: not in the pilot; they cost money and need a provider.
- **Moving an appointment by dragging**: Reschedule does it, with the keyboard too.
- **Recurring appointments and a waiting list for a free time.**

## Tickets

1. **Book an appointment**: rooms and types, the claims, the Schedule, book, reschedule, confirm, cancel, no-show.
2. **The Queue**: check in, walk-ins and emergencies, the weight, the visit that starts from its arrival, Today, live updates.
