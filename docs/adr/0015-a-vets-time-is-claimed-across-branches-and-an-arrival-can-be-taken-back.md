---
status: accepted
date: 2026-12-27
---

# A vet's time is claimed across branches, and an arrival can be taken back

Spec 0002 sketched the scheduling tables before anything booked. Building them showed places where the sketch would let a rule be broken or leave a mistake with no way back.

So, amending spec 0002 ("Scheduling and Resources", "State machines", "Clinical Record"):

- **A `provider` resource has no location**; every other kind has one. A resource per branch would let one vet be booked twice at the same hour, at two addresses. There is one row per staff member, made by the first booking that needs it, and its name is theirs. The appointment keeps its location (IN-5).
- **The type is held to by the database** (RS-2). The deferred `assert_booking()` refuses a commit in which an open appointment does not last what its type lasts, or does not claim one resource of each kind its type asks for, for exactly its time (`vetora.incomplete_booking`); and one in which a cancelled or no-show one still claims anything. The length and the kinds are compared when an appointment is written or moved, so a type changed later leaves the ones already booked alone.
- **Status changes follow one list per table**, held by the trigger `check_move()` (`vetora.wrong_move`, VT025). Beside spec 0002's list: waiting goes back to confirmed when the arrival is taken back, and in progress goes back to waiting (a house call: to confirmed) when the draft visit is cancelled. An arrival goes back from in the room to waiting the same way, or to left when it never waited: a visit started straight away by mistake puts nobody in the Queue. Only an unconfirmed or confirmed appointment is cancelled: a client who is in the building is taken out of the Queue first.
- **`appointment_type.house_call`** marks the type whose visit starts without an arrival. Reading it from "needs no room" would let a clinic that books no rooms start every visit unseen.
- **`arrival.reason`** holds what a walk-in or an emergency comes for, which has no appointment to hold it. The visit's reason starts from one or the other.
- **`clinical_observation.arrival_id`**: a weight taken before the visit names the arrival, and the readings of a visit are its own and its arrival's. The row is append only, so it could not be handed to the visit later. Its arrival is of the same patient, by the key.
- **The Queue is whoever waits**, not today's arrivals as spec 0002 has it: somebody forgotten at closing time would be in no list, and their appointment could be neither moved nor cancelled. An appointment is checked in, or a house call started, on its own day only, and a patient waits under one arrival at a time.
- **An appointment keeps its time and type** once somebody has arrived for it or it is over (`check_plan`).

Every visit names its arrival, or, for a house call, its appointment. A visit started straight from New visit writes its arrival with it, as a walk-in already in the room.

Rejected: making the appointment a status on the visit. A visit exists from the moment somebody is seen (SC-1); the no-shows and the walk-ins would each be half of a row.
