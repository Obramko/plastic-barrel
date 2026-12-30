# Notifications that follow the work: design

Status: designed with the owner on 2026-11-12 and 2026-11-13, from four days of one farm's records. Not
planned, not built. It changes the notifications of the main design (`2026-10-25-farm-manager-design.md`,
4.8.5 to 4.8.10), the reminders of the scheduler design (`2026-10-28-scheduler-design.md`, 4.9) and one
rule of the repeat (`2026-11-07-m2c-queues-design.md`, 6.2). What the farm does to get ready for a person
who is coming is a second design, `2026-11-13-visit-preparation-design.md`.

Decisions the owner made are marked **[owner]**. Values he did not rule on are marked **[default]** and
listed in section 12.

## 1. What the records showed

One farm of eight printers, three people with a linked private chat, no group chat, four days.

- People work in visits. 43 visits cleared about five printers each. Prints that start together end
  together: 204 finishes fell into 87 groups whose neighbours ended at most 3 minutes apart.
- The bot speaks about single printers, and in four streams that do not know of each other: the "print
  finished" lines (4.8.5), the announcement of the next visit (4.8.10), the reminder (4.8.6) and "someone
  is on the way" (4.8.6a).
- The grouping window was set to its maximum of 600 seconds on the first day, to stop the phone from
  buzzing. With it, 38 % of the "print finished" notifications addressed to the person who clears most
  plates never reached the chat, because the plate was cleared before the window closed. The rest came
  10 minutes after the first finish.
- The shift rule (4.8.9) sent them to the wrong people. A helper with a schedule got 99 lines and cleared
  6 of those plates. A helper without a schedule cleared 15 plates on two evenings and was addressed
  nothing.
- 51 of 278 notifications reached no private chat at all: 14 pauses, which go to the app and the group
  chats only (4.8.8), and 37 raised while nobody was on shift.
- Eight pauses for a spool that ran out lasted 23 hours together. One began while a person was at the
  farm and lasted until the next morning.
- One person starts every print. After a helper cleared plates in the evening, the printers stood free
  for 17.8 hours together, half of them for more than 23 minutes, because nothing told that person.
- A print lost to a Klipper shutdown arrives as "needs check" with no reason. At night it goes to nobody,
  and nobody is told in the morning.
- The reminder with "I'm going" works: 13 of that person's 29 visits began within minutes of the answer.
  11 began before any message about those plates had reached the chat.
- Nothing records which messages went out, or whether an action came from the app, the bot or the
  printer. The numbers above about delivery come from replaying the bot's rules over the stored
  notifications.

## 2. Principles

- The chat bot is for running and looking after the farm now: printers, prints, visits, pauses,
  failures, hardware. A notice that asks nothing of a person at the farm, or of the person who starts
  prints, stays in the app. **[owner]**
- The farm speaks about visits, as people work in visits.
- How soon a person has to act decides the route. A stopped print and a finished one do not wait in the
  same queue.
- The farm does not ask for a button when it can see what happened. **[owner]**
- A group chat is an addition. Nothing that matters goes to group chats only. **[owner]**

## 3. Who a message can go to

| Addressee | Who | Follows shifts |
|---|---|---|
| On site | A person on shift at the location (scheduler design 4.1), by schedule or by an announced change, which includes the answer of section 6 | yes |
| Dispatcher | A person who may start prints (`prints.start`) | no |
| The person who acted | Whoever started the print, pressed the button or sent the file | no |
| The author's choice | Clearing holds and print blocks, as today (scheduler design 5.8) | as chosen |

The dispatcher does not follow shifts because that person acts from anywhere. On the farm of section 1 a
quarter of all starts were made outside the starter's own shift, most of them in the evening. **[owner]**

"At night" below means: nobody is on site.

## 4. Four shelves

| Shelf | What | Goes to | When and how |
|---|---|---|---|
| Now | A print stands still or is lost; hardware is in danger | On site and the dispatcher | At once, outside any window, with a sound, with the reason |
| Visit | Plates to clear, checks to confirm, spools to change | On site, in turn | One message per visit, one sound |
| Dispatcher | Printers that are free with nothing started; starts and repeats that failed | The dispatcher, the person who acted | At once or after a short delay, one message per visit |
| Log | Everything else | Nobody | The app only |

The app's centre and its badge keep showing every notification to everyone it is for, as today. This
design changes what channels send.

## 5. The visit message

### 5.1 One message with states

Each chat has at most one message per visit at a location. It replaces the "print finished" lines, the
announcement of 4.8.10 and the reminder of 4.8.6 in channels. **[owner]**

| State | Text begins | Sound | Buttons |
|---|---|---|---|
| Planned | "Visit at 10:50: 8 printers" | none | none |
| Time to go | "Time to go: Mittens, Socks, Tiger (3 printers)" | once | "I'm going", and "I'll go on the next one" when 5.3 applies |
| Someone is on the way | "You are on the way" for that person, "Ann is on the way (since 10:41)" for the others | none | For the person: the clearing buttons of each printer (M2c design 7) and "Not going" |
| Postponed | "You go at 10:50" | none | "Going now" |
| Done | "Visit done at 11:06: 8 printers cleared", or whatever else the visit did ("1 spool replaced", "1 print resumed") | none | none |

A channel that cannot ring by editing sends "Time to go" as a new message and removes the planned one.
Every other change is an edit of that message, without a sound.

The planned state appears `visitNoticeDelayMin` after the last work at the location, as the announcement
of 4.8.10 does today, and follows the visit forecast.
A private chat gets it only while its person is on shift and will still be on shift, with their own
tolerance, at the visit's should-go time (changed on 2026-11-18, F204). **[owner]**

Example. Seven printers finish between 10:34 and 10:40 and Luna ends at 10:50. Today the chat rings four
times: "Visit at 10:50" at 10:17, seven "print finished" lines at 10:44, "Time to go" near 11:00 and one
more "print finished" line at 11:00. With this design it rings once.

### 5.2 When it rings

The planned visit stays as the planner computes it (main design 2.1.8, ADR 0017). The call no longer
waits for the visit's last printer.

- The farm calls once a first group of the visit's printers is ready and no other printer becomes ready
  within `visitCallGatherMin` (5 minutes). **[owner]**
- The call is never earlier than the minimum interval after the last visit, and the idle allowance
  applies to it, as they apply to the should-go time today. **[default]**
- A printer that becomes ready after the call joins the message by an edit.
- A paused print rings by itself (7.2). A call about nothing but paused prints makes no sound for a
  person or a group their message already rang for. **[owner]** The call a person asked for by putting the
  visit off (5.3) rings, and so does one in a channel that cannot send silently. **[default]**

Example. Mittens, Socks and Tiger are ready at 10:40 and nothing else ends before 10:50. The call goes
out at 10:40, where today it waits for Luna.

### 5.3 "I'll go on the next one"

When another printer of the plan becomes ready within `visitNextNearMin` (15 minutes) of the call, the
message shows it at once and offers a second button. **[owner]**

```
Time to go: Mittens, Socks, Tiger (3 printers)
Next visit at 10:50: Luna
[I'm going] [I'll go on the next one]
```

- "I'll go on the next one" turns the message into the postponed state. At the next visit's time the
  person gets one new call with every printer. **[owner]**
- Nobody else is called meanwhile: the turn of 5.4 counts from the next visit's time. **[owner]**
- The button is not offered once the oldest ready plate has waited longer than the minimum interval
  between visits, so a visit cannot be put off without end. **[owner]**
- A postponed visit is one person's answer, like "I'm going" (4.8.6a): one at a time per location, kept
  across a restart, taken back by "Going now".

### 5.4 Who is called first

The call goes to people in turn. **[owner]**

- First to the person on site who made the last visit today. When nobody on site has made one today,
  to everyone on site at once. **[default]**
- When nobody has answered after `visitCallTurnMin` (10 minutes), everyone else on site is called.
  **[owner]**
- An answer by anyone ends the turn.
- A person in quiet hours (main design 4.8.3a) is passed over: the call reaches them silently and the
  turn goes on to the others at once. When everyone on site is quiet, nobody's phone rings. **[owner]**

Example. Ann has cleared plates twice this morning, Bob none. At 11:00 the call rings in Ann's chat only.
She answers, and Bob's phone stays quiet. Had she not answered, Bob would be called at 11:10.

### 5.5 What the others see

- A person who has not been called sees the visit in their chat without a sound, with who is on the way.
- A person who has been called and did not answer gets one new message with a sound when someone else
  answers: "Ann is on the way (since 10:41), no need to go". This is the rule of 4.8.6a, now only for
  those whose phone already rang. **[default]**

### 5.6 What the message says

- The printers to clear, in walk order, with their count.
- Printers whose spool has to be changed and paused printers someone should look at, named apart, as
  the announcement does today (main design 4.3.12).
- What to bring. When a printer of the visit waits for a spool, a line names the filament by maker,
  name, material and colour, with the number of spools. **[owner]**
- Where "Cleared, repeat" will not work, only for reasons a person can act on before leaving: no spool
  is known on the printer, the order refuses the colour, the run has no plate version, the plate needs
  several tools. Passing reasons, such as heating or a busy power source, are not shown. **[owner]**
- A spool that may run short is not such a reason by itself. The message follows the advice of main
  design 4.5.14: "change the spool before the repeat" with the pause it would cost, or only the period
  in which the spool runs out. Either way the spool is in the line of what to bring. **[owner]**

```
Time to go: Mittens, Socks (2 printers)
Change the spool: Tiger
Luna: change the spool before the repeat, or it stops at 20:50 and waits until 08:00
Take: Whisker Works PLA Matte Black, 2 spools
[I'm going]
```

### 5.7 The repeat follows the advice

"Cleared, repeat" from a channel or from a printer's service file starts the print when the advice of
4.5.14 is to use the spool up. It stops only when the advice is to change the spool first. **[owner]**
Today it stops on any spool warning, so the message of 5.6 and the button would disagree. This changes
M2c design 6.2 for one warning; a refused colour and an unknown spool still stop a repeat.

### 5.8 The greeting and the farewell

Rewritten with the owner on 2026-11-18. It was "The first call of a shift", whose block of what happened
overnight now rides with the greeting. A person hears from the farm when their time at it begins, and
again when the farm needs nothing more from them that day. **[owner]**

#### The greeting

The first message of a person's stretch of presence at a location greets them, and it is one message.
**[owner]** It goes out as the stretch begins. Only the first message of the stretch greets: when
anything else reaches the person first, such as a Now message of section 7, that stretch has no
greeting. **[default, F211]**

- When a call is due as the stretch begins, the greeting is that call: "Time to go" with the block
  "While nobody was here", ringing as a call does.
- Otherwise it is the visit message in its planned state, without a sound: the block and the next visit.

```
Good morning. Time to go: Mittens
While nobody was here:
Whiskers: Klipper stopped at 05:50, lost communication with the MCU
[I'm going]
```

```
Good morning. Nothing happened while nobody was here.
Visit at 08:40: Luna, Ginger
```

- The block holds the pauses, failures and checks of section 7 that went to nobody while no one was on
  site (7.2), joined by cause, those still open when the greeting goes out. A pause someone resumed is not
  in it.
- It covers any stretch with nobody on site: the night, or an afternoon. **[owner]**
- The line "Nothing happened while nobody was here" appears only when the location was empty before the
  stretch began and nothing went to nobody while it was, closed since or not. With someone else on site
  the greeting names the next visit alone. **[default, F211]**
- The greeting stays on that message while it lasts, edited as the visit changes. When the planned
  greeting makes way for a call that rings, the call carries the greeting on. A greeting taken away in
  any other way does not come back in that stretch. **[default, F211]**
- The greeting is always a new message. A message sent before the stretch, such as a call still open
  from the day before, is not edited to greet: the person would not see it. **[default, F211]**
- A person without a schedule is greeted by the reply to their answer to the question of section 6:
  "Until 22:00, noted.", then the block and the next visit. **[owner]**
- A stretch announced ahead, such as "coming" or "drop by", is greeted when it begins, as a scheduled
  one. A stretch after a break (scheduler design 4.1b) gets no greeting. **[default]**
- The head follows the location's local time when the greeting's message goes out: "Good morning"
  before 12:00, "Good afternoon" until 18:00, "Good evening" after. **[owner, 2026-12-14]** It was the
  time the stretch began.
- A planned greeting with nothing after it, no visit and no block, is not sent, also when it would say
  "Nothing happened while nobody was here". The greeting then waits for the first visit message of the
  stretch that carries something. A farm that stands still sends nothing. **[owner, 2026-12-14]**
  See `2026-12-14-no-empty-greeting-design.md`.
- A Google Chat direct message cannot be silent, so the greeting rings there; it comes once per stretch.
  **[default]**

#### The farewell

When the farm needs nothing more from a person that day, it says so and tells them what happens while
nobody is there. It goes by what the person did, not by the clock. **[owner]**

- It goes out `visitNoticeDelayMin` after the last work at the location (4.8.10), to each person on shift
  whose presence, with their own tolerance, ends before the next visit's should-go time, or when no visit
  is planned. That is the moment the planned visit would have reached them; a person who will be gone by
  the visit hears nothing of it (5.1). **[owner]**
- Only work during the person's own stretch counts, so nobody is told goodbye as they arrive; none goes
  out while a call is live or someone is on the way, and a delay of 0 turns it off with the planned
  visit's notice. **[default]**
- Example. Ann's shift runs until 22:00. She starts the last prints at 20:05 and the next visit is at
  01:30: the farewell comes at 20:20. Had she started them at 21:55, it would come at 22:10.

```
That's all for today, thank you. While nobody is here:
Mittens ends at 01:30 and waits until 08:00
Luna prints until 09:40
Next: Ann at 08:00
```

- It names the printers that need a person before the next one comes, with until when they wait, the
  prints that go on past that, and who comes next and when. "Next" is only someone who arrives after the
  person leaves. Someone already there who stays on is named on a line of its own, "Still on site:
  Whiskers", and then nothing waits for nobody. **[default, 27.11]**
- It belongs to the person's last stretch of the local day. A stretch the person comes back after the
  same day, past a break (scheduler design 4.1b) or any other gap, gets no farewell. **[owner, 27.11]**
- Spools that run out are not named yet: the farm does not know when a running print's spool runs out
  (the forecast's runout advice gets no running prints). They join once it does. **[default]**
- It comes without a sound, once per stretch. **[default]**
- Private chats only; a group chat has no person to say goodbye to. **[default]**
- Later work that leaves the rule true edits the farewell without a sound. Work that brings a visit back
  inside the person's shift brings back the planned visit (5.1). **[default]**
- The farewell changes no presence: the person stays on shift as they announced. **[owner]**
- After the farewell everything reaches the person as before. The first message that needs them again
  in that stretch, a Now message of section 7 or a "Time to go", begins with an apology: "Sorry, something
  came up after all. Have a look if you still can." **[owner]** The next ones carry no apology until
  another farewell, and a restart of the channel forgets an apology it owed. **[default]**

Example. Ann's farewell came at 20:20. At 20:40 Tiger stops with an error and her shift still runs until
22:00. She gets the Now message about Tiger, and it begins with the apology.

### 5.9 "Print finished" outside the visit

Channels send no separate "print finished". A person can switch it back on for their own chat. **[owner]**

## 6. "Are you at the farm?"

A person on no shift who does something at the printers is asked. The farm does not guess presence from
actions (scheduler design 4.10, 14.3): the answer is an announced change, like `/staying`. **[owner]**

- The question goes to the person's private chat after their first clear or confirmed check outside
  their announced presence: "Are you at the farm? Until when?", with answers such as "1 hour",
  "2 hours", "Until 22:00" and "Leaving now".
- An answer with a time is a `stay_until` change. From then on the person is on site.
- No answer changes nothing. The question is asked once per stretch of work. **[default]**
- It is not asked at the start of a scheduled shift. **[owner]**
- A plate cleared from the printer's screen or by a service file names no person, so nobody is asked.

Example. Bob has no schedule. At 20:00 he clears the first plate, answers "Until 22:00" and is called for
the 20:45 visit. Without the question he is addressed nothing all evening.

Changed on 2026-11-14 by the question until when (`2026-11-14-shift-end-question-design.md`, section 9):
this question and that one are one question. It offers the ends of the visits worth staying until when
the planner has any, and "1 hour", "2 hours" and the next whole hour plus two otherwise. A person who
answered either with a time is not asked the other that day.

## 7. Now: a print that stands still or is lost

### 7.1 What goes here

| Event | Text carries |
|---|---|
| A print pauses (`print_paused`) | The cause: the spool ran out, the filament jammed, or none known |
| A filament change is due (`filament_change_needed`) | What to load |
| A print fails or is cancelled | Why, when the farm knows: "Klipper stopped: lost communication with the MCU" |
| A check is needed (`needs_check`) after a failure, an emergency stop or a restart of Klipper | The reason of the check |
| A printer goes offline during a print | Since when |
| A start or a repeat did not begin | The reason, as today |
| A hardware warning: under-voltage, an overheating host, MCU or driver, a short circuit | The warning |
| Heaters or motors left on without a print (`left_on`) | Since when |
| A paused printer whose nozzle stays hot (7.4) | Since when, and the temperature |

This ends "the app and the group chats only" of 4.8.8 for the pause, the filament change and the left-on
warning. **[owner]**

### 7.2 Route

- At once, outside the grouping window, with a sound, to the people on site and to the dispatcher.
  **[owner]**
- At night the pauses, failures and checks go to nobody. They wait for the greeting of 5.8. Nothing
  changes at the printer until someone comes. A person may switch on "wake me on a failure" for their own
  chat. **[owner]**
- Hardware warnings, the left-on warning and the hot nozzle of 7.4 go to the dispatcher at any time,
  also at night: the heat can be switched off from the app. **[owner]**
- The same cause on several printers within one minute is one message. **[default]**
- When someone is on site and nothing has changed after 15 minutes, the message is sent once more.
  **[default]** A person who answered the visit the printer is in, by going, putting it off or
  declining, does not get it again. **[owner]** Danger to the hardware is repeated to them all the same.
  **[default]**
- The message is edited when the state ends: "resumed at 21:07", or "spool replaced, print resumed at
  21:07" when the farm recorded a replacement during the pause or within two minutes of the resume.
- "Spool replaced" stays under a runout, as today.

### 7.3 Checks that are nobody's news

A check a person caused and lifted themselves, such as the one after a printer returns to service, goes
to the log. So does every check raised by a restart of the manager: on the farm of section 1 those were
137 of the 173 "needs check" notifications of eleven days. **[default]**

### 7.4 A long pause with a hot nozzle

Some printers keep the nozzle hot for as long as a pause lasts. The left-on warning does not see it,
since a pause is not "no print".

- When a printer has been paused longer than `leftOnWarnMin`, its nozzle still has a target above zero
  and nobody is on site, the farm raises a warning: "Tiger: paused since 20:55, nozzle still at 220 °C".
- A setting says what the farm does: `warn`, the default, or `off`. It sits on the catalogue scale
  (farm, model, profile, printer). **[owner]**
- The farm never lowers the temperature by itself.

## 8. Messages to the dispatcher

- "Free and waiting for a print: Mittens, Socks, Tiger. Cleared by Bob at 20:00" goes out
  `freePrintersNoticeMin` (5 minutes) after a plate was cleared when no print has begun on that printer,
  one message per visit, edited as printers start. **[owner]**
- It does not follow shifts (section 3). A person's quiet hours, once they exist, are what silences it.
  **[owner]**
- A printer left out of service, held by a check or under a print block is not listed. **[default]**
- A start that did not begin and a repeat that did not start go to the person who acted and to the
  dispatcher, at once.
- When the scheduler starts prints by itself (M3), a printer it is about to start is not listed.

Example. Bob clears three plates at 21:38. At 21:43 nothing has started, and the person who starts prints
gets one message. Had they started the prints at 21:40, as on most days, none would go out.

## 9. The route of every kind

"App" means the centre and the badge only.

| Kind | Channels |
|---|---|
| `print_finished` | A line of the visit message (5); app |
| `print_failed`, `print_cancelled` | Now (7), and the printer joins the visit, with clearing buttons |
| `print_paused`, `filament_change_needed` | Now (7) |
| `needs_check` | Now (7), or app only (7.3) |
| `printer_offline` | Now when a print was running; else the dispatcher, without a sound |
| `printer_online` | An edit of the offline message; no notification of its own |
| `printer_warning`: hardware, `left_on`, the hot nozzle | Now, to the dispatcher at any time |
| `printer_warning`: `bed_out_of_level`, `light_stuck_on` | The dispatcher, without a sound, once it has lasted 5 minutes **[default]** |
| `printer_warning`: `spoolman_mismatch`, `software_warning` | App only **[default]** |
| `spool_replaced_refused` (added 22 December 2026) | Now, to the people on site: they changed the spool a moment ago, and only they know which one it is |
| `run_needs_details` | The person who cleared, without a sound; with no person, people with `rejects.view` **[default]** |
| `print_start_failed`, `repeat_not_started` | The person who acted and the dispatcher, at once |
| `upload_waiting`, `plate_version_added`, `distribution_failed` | App only **[default]** |
| `catalog_rate_limited` | App only **[owner]** |
| `clearing_hold_*`, `print_block_*` | The author's choice, at once, as today |
| `deadline_at_risk` | Nothing creates it; when it is built, app only **[default]** |

Three faults found on the way are fixed with this design: a print block's message names who set it and
the note (scheduler design 5.8); `plate_version_added` and `distribution_failed` close; a hold or a
block announced to nobody but the group chats says so in its form when the farm has no group chat.

## 10. The record of what was sent

Built first, so the farm can be measured before and after the rest. **[owner]**

- Every message a channel sends is recorded: the chat, the time, the shelf and state, whether it rang,
  the printers and notifications it is about, and when it was edited or removed.
- Every press of a button in a channel is recorded: who, when, which.
- Actions keep the channel they came from: a clear, a start, "I'm going", a presence change and "spool
  replaced" store `web`, `bot` or `printer`. The server knows it today and drops it.
- The channel stays on the action's own row. The sent messages and the presses are removed after
  `deliveryLogDays` (90), a farm setting beside the notification settings; a daily job does it.
  **[owner]** for the setting and the clean-up, **[default]** for the number.
- Notifications themselves are not removed by this setting. **[default]**

It answers what could not be answered here: whether anyone presses "Cleared" in a chat, how many
messages a person gets in a day, and how long after a call a visit begins.

## 11. Settings

| Setting | Default | Scale | Meaning |
|---|---|---|---|
| `visitCallGatherMin` | 5 | farm, user | 5.2 |
| `visitNextNearMin` | 15 | farm, user | 5.3 |
| `visitCallTurnMin` | 10 | farm | 5.4 |
| `freePrintersNoticeMin` | 5, 0 is off | farm | 8 |
| `deliveryLogDays` | 90 | farm | 10 |
| `pausedHotNozzle` | `warn` | farm, model, profile, printer | 7.4 |
| `printFinishedInChat` | off | user | 5.9 |
| `wakeOnFailure` | off | user | 7.2 |

- `notificationGroupS` stays and joins what is raised together on one shelf. The Now shelf does not wait
  for it. **[default]**
- `visitNoticeDelayMin` and `closedMessages` stay as they are.
- `visitToleranceMin` keeps both its uses: the planner's grouping and the end of a shift (4.8.9).

## 12. Values the owner did not rule on

- 5.2: the minimum interval and the idle allowance apply to the earlier call.
- 5.4: who is first when nobody on site has made a visit today.
- 5.5: the "no need to go" message rings only for those already called.
- 5.8: only the first message of a stretch greets, whatever it is; the greeting's line "Nothing happened"
  only after an empty location where nothing went to nobody; the greeting stays on its message, moves
  to the call and never comes back once taken away; it is always a new message; a stretch after a break is not greeted; the greeting rings in Google
  Chat.
- 5.8: only work during the stretch counts for the farewell, none while a call is live; what it names,
  without spools for now; without a sound; private chats only; later work edits it; the apology only on
  the first message after a farewell.
- 6: the question is asked once per stretch of work.
- 7.2: one message for the same cause within a minute; one repeat after 15 minutes.
- 7.3: which checks go to the log.
- 8: which free printers are not listed.
- 9: the routes marked there.
- 10: 90 days; notifications are not pruned.
- 11: the scales of the new settings and the use of `notificationGroupS`.

## 13. What changes elsewhere

- Main design 4.8.5, 4.8.6, 4.8.6a, 4.8.7, 4.8.8, 4.8.9 and 4.8.10, and backlog {12.4bg}.
- Scheduler design 4.9, for whom a reminder goes to, and 4.10, which stands: the question of section 6
  is an announced change.
- M2c design 6.2 and 7, for the repeat of 5.7.
- ADR 0017 named two bot messages over the one plan and a call at the should-go time. ADR 0020 records
  the one message and the earlier call.

## 14. Order of building

1. The record (10).
2. The Now shelf and the routes of section 9.
3. The visit message (5), the turn (5.4) and the question (6).
4. The dispatcher messages (8), and the greeting and the farewell (5.8).

The preparation of the farm for a visit follows, by its own design.

## 15. Not in this design

- Switches per kind (main design 4.8.3, 4.8.4b). The two switches of section 11 are the only personal
  choices added here. Quiet hours per person were designed on 2026-11-15 in main design 4.8.3a: messages
  in quiet hours go out silently, and the turn of 5.4 passes over a person who is quiet.
- Binding group chats to locations or printers.
- The scheduler's own idle cost. It still counts a group's first printer as idle until the planned
  visit's time (ADR 0017), though people are now called earlier. Whether the engine should plan with the
  earlier call is for the farm's history to answer.
- Removing old notifications.
