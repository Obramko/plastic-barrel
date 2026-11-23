# Asking until when: design

Status: designed with the owner on 2026-11-14 (backlog F61). Not built. It adds a flexible end to the
weekly schedules of the scheduler design (`2026-10-28-scheduler-design.md`, 4.1 and 4.2, "the scheduler
design" below) and changes the question "Are you at the farm?" of the notifications design
(`2026-11-13-notifications-design.md`, section 6).

Decisions the owner made are marked **[owner]**. Values he did not rule on are marked **[default]** and
listed in section 12.

## 1. The problem

{1.1} A shift has one end. The planner takes it as the moment the last person leaves, and a print that
ends after it waits until the next morning (scheduler design 4.4).

{1.2} Some people do not know in the morning when they will leave. Ann's schedule says 09:00 to 18:00,
but on many days she stays until 20:00 or 22:00, and she decides late in the day. The planner plans for
18:00. At 14:10 Mittens is cleared and gets an 18-hour plate for the night, where a 4-hour plate that Ann
clears at 18:10 and a long plate after it would have printed more.

{1.3} The farm asks the person until when they stay, and offers the times that matter for the plan:
"until 18:00 / 18:40 / 19:20 / 22:40", each one the end of a visit that clears more printers. The answer
sets the end of their presence.

## 2. A flexible end

{2.1} A stretch of a person's weekly schedule may have a latest end beside its end: "until 18:00, maybe
until 23:00". The end (`to`) stays what the planner plans with; the latest end (`latest`, local "HH:MM")
only bounds the question. **[owner]**

{2.2} The latest end lies after the end and within 24 hours of the stretch's start; at or before the
start's clock time it falls on the next day, as `to` does. **[default]**

{2.3} Staffed hours have no flexible end: there is nobody to ask. A `present` date exception has none
either. **[default]**

{2.4} An announced change that moves the end of that stretch (`stay_until`, `leave_at`, or a
`not_coming` that cuts its end) makes the end known. From then on the stretch has no flexible end, and
the question of that day is closed. **[default]**

{2.5} A break (scheduler design 4.1b) does not touch the flexible end: the afternoon after lunch keeps
it.

## 3. An open end

{3.1} A person has an open end at a location while all of these hold:

- they are on site now, in a stretch with a flexible end;
- the end of the window without them is earlier than their latest end. The window without them is
  everyone else's presence at the location, the staffed hours included, joined as the scheduler design
  4.3 joins windows; its end is the earliest end (`E`) below;
- nobody has closed the question of that day (6.5, 7.1).

{3.2} `E` is the later of the person's own end and the end of the window of the others that holds it.
**[owner]** The choices lie between `E` and the latest end.

Example. Ann has 09:00 to 18:00, maybe until 23:00. Bob works 12:00 to 20:00. Until 20:00 someone is at
the farm anyway, so `E` is 20:00: Ann's answer only matters after it, and her choices start there.

{3.3} When two people at one location have open ends, both are asked. Each sees choices worked out as if
the other left at their own end. **[owner]**

## 4. When the chat asks

{4.1} The chat asks when the answer changes a decision. The engine decides twice for the location: once
with the person leaving at `E` and once with them staying until the latest end. When a ready printer, or
a reservation whose pre-heat has not begun, gets a different decision (a different kind, or a different
plate), the answer matters. **[owner]**

{4.2} It never asks earlier than `shiftEndAskLeadMin` (180 minutes) before `E`: at 10:00 a person does not
know about the evening. **[owner]**

{4.3} After "Don't know yet" or no answer the chat asks again at a later moment that matters, at least
60 minutes after the last time it asked, and at most 3 times a day for that person and location.
**[owner]**

{4.4} It asks no more that day after an answer with a time (7.1) or "Don't ask today" (7.3), and not
once the person has left. **[owner]**

{4.5} The question needs decisions. With the scheduler `off` the chat never asks; in `shadow` and `on` it
does. **[default]**

> Note, 23 November 2026: since stage 2 of the scheduler rethink
> (`2026-11-23-scheduler-rethink-design.md`) the question needs no scheduler. It is asked whenever a print
> ends between `E` and the latest end, with the choices `E` and the ends of the visits in which the visit
> forecast clears those printers. Owner decision, 23.11.

## 5. Waiting for the answer

> Note, 23 November 2026: since stage 2 of the scheduler rethink nothing waits for the answer: no
> `awaits_shift_end` wait, and the answer only moves the person's presence, as `/staying` does. Owner
> decision, 23.11; see `2026-11-23-scheduler-rethink-design.md`. Section 5 describes the old scheduler.

{5.1} When the chat asks, every printer whose decision depends on the answer waits, for up to
`shiftEndWaitMin` (15 minutes). Its decision is `wait` with the reason `awaits_shift_end`, which names the
person and until when the farm waits. A reservation of such a printer whose pre-heat has not begun goes
back. **[owner]**

{5.2} A person without a linked private chat is not called; the wait starts all the same at the moment
the chat would have asked, and only the app can end it. **[owner]**

{5.3} An answer ends the wait at once, and the loop runs, as after any presence change (scheduler design
4.11, with no minimum saving).

{5.4} When the wait runs out with no answer, the engine plans with the person leaving at `E`, and the
question in the chat is edited to say so and what came of it. **[owner]**

```
Until when are you staying today?
No answer by 15:15. Planned for 18:00: Mittens prints the cat wand handle ×6 until 17:40,
Socks the laser mouse shell ×4 until 05:10.
```

In `on` it says "Started", in `shadow` "Planned". **[default]** The edit removes the buttons for a moment;
the question stays open in the app, and the chat may ask again (4.3).

> Note, 23 November 2026: since stage 2 of the scheduler rethink no wait runs out, so the question is
> never edited this way.

## 6. The choices

{6.1} The choices come from the plan in which the person stays until the latest end. The engine decides
with that presence and builds the visit forecast (scheduler design 2.3). Each visit of the location that
is called after `E` and done by the latest end gives one choice: the time its walk ends (the `doneAt` of
its last printer), rounded up to 5 minutes. **[owner]**

{6.2} `E` itself is always a choice: "until 18:00", as in the schedule.

{6.3} At most 5 times are shown: `E`, the last visit, and up to 3 visits between them that clear the
most printers, the earlier one on a tie. They are listed in time order. **[owner]**

{6.4} Three more answers follow the times: "Other time", "Don't know yet" and "Don't ask today".
**[owner]**

Example. Ann's end is 18:00 and her latest end 23:00. The plan in which she stays has visits done at
18:37 (Mittens), 19:16 (Socks and Ginger), 19:48 (Tiger), 20:29 (Luna), 21:08 (Mittens again) and 22:36
(Socks again, after a long plate). Ann sees "18:00, 18:40, 19:20, 19:50, 22:40". The visit at 19:20
clears two printers; the others between clear one each, and those at 20:30 and 21:10 lose the tie as
the later ones.

{6.5} With no visit between `E` and the latest end the farm has nothing to offer and does not ask; the
app shows nothing. **[default]**

{6.6} The choices are worked out again at every decision run, so the app and an unanswered chat message
show the current ones.

## 7. The answers

{7.1} A time is a `stay_until` change with that time, through the same path as `/staying`, with the
channel it came from. It closes the question of that day. **[owner]** A time before the person's end
moves the end earlier, as `stay_until` does today.

{7.2} "Don't know yet" ends the wait (5.1) at once, so the printers do not wait for nothing. The engine
plans with `E`, and the chat may ask again (4.3). **[owner]**

{7.3} "Don't ask today" closes the question for the rest of the day, in the chat and in the app. The
engine plans with `E` and never waits on that person that day. The person can still say a time through
`/staying` or the quick changes. **[owner]**

{7.4} "Other time" opens a time picker in the app. In a chat the bot answers "Send the time, such as
20:15" and takes the next message with a time from that person as the answer. **[owner]**

{7.5} Every answer is recorded with where it came from (`web` or `bot`) and when.

## 8. Where the question shows

{8.1} The app shows the question as soon as the person has an open end (3.1) and choices (6.5), from the
start of the shift, without a sound: a card above the quick changes of presence, with the buttons of
section 6. It stays until it is answered or closed. **[owner]**

{8.2} The chat asks only at the moments of section 4, in the person's private chat, with the same
buttons. **[owner]** A person who answered in the app before that moment is not asked in the chat.

{8.3} An answer from either place closes the other: the card goes away, and the chat message is edited to
"Until 19:20, noted." without buttons.

{8.4} The server works out the question, the choices and the waits; a channel only shows them and sends
the answers back (notifications plan R1). A second channel needs no rule of its own.

## 9. "Are you at the farm?"

{9.1} The question of notifications design 6 and this one are one question: "until when". They share the
choices of section 6 and the answers of section 7. **[owner]**

{9.2} For a person with no shift, asked after their first clear outside presence, the latest end is
midnight at the location or the start of the next presence there, whichever is earlier, and `E` is now.
**[default]** When section 6 gives no visit, the choices fall back to "1 hour", "2 hours" and the next
whole hour plus two, as notifications plan R12 has them. "Leaving now" stays one of its answers.

{9.3} The rule "at most once a day per person and location" of notifications plan R12 becomes the rule
of 4.3 and 4.4 for both: after a time or "Don't ask today" nothing more that day, after "Don't know yet"
or silence again at most 3 times a day, 60 minutes apart. Whoever answered one with a time is not asked
the other that day. **[owner]**

{9.4} This design is built first. Notifications plan Task 3.6 then reuses its feed, its message and its
answers, and adds only the trigger "a clear outside presence".

## 10. Settings

| Setting | Default | Scale | Meaning |
|---|---|---|---|
| `shiftEndAskLeadMin` | 180 | farm, user | 4.2 |
| `shiftEndWaitMin` | 15, 0 is no wait | farm | 5.1 |

The 60 minutes between asks, the 3 asks a day, the 5-minute rounding and the 5 times shown are
constants. **[default]**

## 11. What is stored

{11.1} The latest end is a field of the stretch in `person_schedules.weekly`. No column changes.

{11.2} One row per person, location and local day holds the question: when the app first showed it, when
the chat last asked and how many times, until when the farm waits, the answer (`time`, `unknown`,
`stop_today`, or none yet), when and through which channel it came, and what the engine did when the
wait ran out. It survives a restart, so a wait and the limits of 4.3 do too.

## 12. Values the owner did not rule on

- 2.2, 2.3, 2.4: the bounds of the latest end, no flexible end on staffed hours or `present` exceptions,
  and which changes make the end known.
- 4.5: no question with the scheduler `off`.
- 5.4: "Started" or "Planned" in the edited text.
- 6.5: no question when no visit lies between `E` and the latest end.
- 9.2: the latest end and the fallback choices for a person with no shift.
- 10: the scales of the two settings and the constants.

## 13. What changes elsewhere

- Scheduler design 4.1 and 4.2 point here for the flexible end and the question.
- Notifications design 6 and notifications plan R12 and Task 3.6 point here (section 9).

## 14. Not in this design

- Learning a person's usual end from their history.
- A flexible start ("I come at 09:00, maybe 11:00").
- Asking in a group chat.
