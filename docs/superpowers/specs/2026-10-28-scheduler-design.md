# plastic-barrel: scheduler

Superseded on 23 November 2026 by `2026-11-23-scheduler-rethink-design.md` and ADR 0021, except the
parts that design keeps (planned visits, presence, print blocks, print times, runout advice).

Design for M3, 28 October 2026. The owner settled every decision in it on 27 and 28 October 2026.
Revised on 2 November 2026 for plates that serve several orders (9.5 to 9.8, spec 4.3.18), on
12 November 2026 after a replay of the farm's own starts (section 17), and on 16 November 2026 after
the first day in mode `on` (section 18).

Every statement has a number, as in the farm manager design (`2026-10-25-farm-manager-design.md`, "the
spec" below). This document works out the spec's sections 4.3 (scheduling), 4.4 (power budget) and
4.5.7 (runout advice) for the M3 milestone (spec 11.4), and moves print blocks (spec 12.4e) into the
design. Where the two disagree, this document wins. Items marked with a D number are calls the designer
made on the owner's behalf; section 15 collects them and says which the owner has approved.

The reasoning, the questions SQ1 to SQ30 with the owner's answers, and the numbers from the simulation
are in the scheduler draft (`2026-10-27-scheduler-draft.md`, "the draft" below). The draft's prototype
and simulation stay on a branch as a reference and are not part of the product.

Automatic bed measurements are designed in the bed level check (`2026-10-27-bed-level-check-design.md`,
"bed level" below). This document only says where the scheduler makes room for them.

## 1. Intent

{1.1} A printer that has finished stands idle until someone clears its plate. Operators do other work
and visit the printers from time to time, so a print that ends just after they leave waits for the next
visit, which at night means the next morning.

{1.2} Today people plan around this by hand: identical parts so that printers finish together, long
prints to cover the night. The scheduler takes over that planning.

{1.3} Each time a printer is cleared, the scheduler picks the next plate for it. The pick weighs the
priority of the work against the idle time the plate leads to, and against whether the farm has power
to heat the bed now.

{1.4} The scheduler only plans. Nothing starts without a cleared plate (spec 4.1.3), the power budget
enforces its own limit at run time (spec 4.4), and guards can veto any start (spec 4.2.14). The
scheduler never stops a running print.

## 2. Inputs and outputs

{2.1} Inputs, read fresh at every decision:

| Input | Where it comes from | Used for |
|---|---|---|
| Printers: state, mode, tags, queues served, loaded spool, power source and start cost, pre-heat time | adapter, printer settings, Spoolman | who can print what, and when |
| Busy printers: predicted end and the parts on the plate | ETA (spec 4.2.4) | visits, same-part visits |
| Plates: required tags, material, colour, duration, filament, parts yielded | slicer metadata (spec 4.6.3) | candidates and their cost |
| Queues and orders: priority, deadline, remaining parts of the open batch | spec 3.9, 3.10, 4.3.13 | priority, demand |
| Presence: when each person is at the farm | weekly schedules, date exceptions, announced changes (section 4) | visits, and who each visit belongs to |
| Each person's settings: minimum interval, tolerance, clearing duration per printer | settings cascade, person scale (ADR 0013) | visits |
| Power sources: capacity, and power already held | spec 4.4 | pre-heat slots |
| Print blocks | farm, location, place and printer (section 5) | what may start, and when |
| Bed measurements due: the last controlled measurement, its interval and the forced interval, the expected duration | bed level 6.1, 6.5, 8.3 | a measurement in front of a plate (3.4) |
| Scheduler settings | settings cascade (section 12) | the rules of section 6 |

{2.2} One output per ready printer:

- `start`: the plate and its allocation, the orders it serves and the parts each gets (9.5), when
  pre-heat begins, when the print is sent, the
  expected end, the visit that clears it, the expected idle time, the plate likely to follow it, and
  the reasons (section 11);
- `wait`: one reason, such as "no plate matches its tags, loaded filament and queues" or "print block
  until 07:00 (neighbours sleep)";
- `measure`: a bed measurement (bed level 6.2) on a printer with nothing to print, or a forced one;
  a `start` may also carry a measurement in front of its plate.

{2.3} A second output is the visit forecast: the planned visits of every location with the printers each
one clears, in walk order ("visit at 22:00: Luna, Mittens, Socks, Tiger"), for the overview and the bots
(spec 4.3.12).
Busy printers show the plate likely to follow, marked as likely and never locked (SQ17).

## 3. The decision loop

{3.1} The loop runs on events: a plate cleared, a print ended, an external print adopted, a presence
change, an order or priority changed, a spool replaced, a power capacity changed, a power slot freed, a
print block set, changed, lifted, beginning or ending, a start confirmed, a bed measurement finished. A slow
tick, every five minutes, catches ETA drift.

{3.2} Each run decides only for printers that are ready: in auto, idle and cleared (spec 4.1.3). For
busy printers it forecasts, and a forecast is never a commitment.

{3.3} Printers choose one after another. The printer with the fewest candidate plates goes first, so
a printer that can print anything does not take the only work a small printer could do. Each choice
uses up demand and a power slot before the next printer chooses (SQ5). The order is greedy: two
printers could sometimes do better by swapping picks. An optimiser can replace it behind the strategy
interface (spec 4.3.9) if the simulation on real history shows it matters.

{3.4} For each printer the step:

1. lists the candidates: plates that yield a part an order with remaining demand needs, where the
   order comes from a queue the printer serves, that match its tags and loaded filament (spec 4.3.1),
   each with its allocation (9.5);
2. finds the earliest power slot for its pre-heat (section 7);
3. plays every candidate forward: pre-heat, print, a spool swap if the spool runs out, the visit that
   clears it, then the plate likely to follow (6.6);
4. ranks the candidates and applies the rule of section 6;
5. when a bed measurement is due, plays the chosen plate forward again with the measurement in front,
   and puts the measurement first when the plate still ends in the visit that would clear it anyway,
   so it adds no idle time. A printer with nothing to print measures whenever it is ready. A
   measurement never goes in front of an order whose forecast misses its deadline, and only a forced
   measurement may add idle time (bed level 6.2, 6.3, 6.5);
6. records the choice with its reasons (section 11).

{3.5} A start with a pre-heat in the future reserves the printer. Later runs may change the plate until
pre-heat begins, but only when the new choice saves at least the minimum saving to replace a
reservation (`reservationMinSavingMin`, 15 minutes by default). When the run was caused by a deadline at
risk or a presence change, that limit does not apply (SQ19). A reservation keeps the allocation it was
chosen with, and its parts lower the demand of every order in it (9.5). Once the bed heats, the choice holds, and
only a person can switch or cancel it (spec 4.2.11).

Example: Tiger holds a reservation for a scratching post base. After an unrelated event, a run finds
wand handles that would save 8 minutes of idle time. With the default of 15 minutes the reservation
stays; with the setting at 0 it switches. If the run came from "I'll stay until 23:45", it switches
whatever the setting says.

{3.6} The scheduler never pre-heats a printer before its plate is cleared: the bed may still hold a
finished print (anti-goal 2.3.3).

{3.7} The selection sits behind one function, `decide(farm, options) → decisions` (spec 4.3.9).
Ranking plugins (spec 4.5.9) tap a waterfall hook between steps 3 and 4 of 3.4.

## 4. Presence and visits

{4.1} Presence is a list of stretches when a person is at a location. Each person's weekly schedule and
date exceptions produce them, and announced changes edit them. Everyone who has presence at a location
holds the permission to clear plates there (`printers.operate`) and clears every printer of that
location; the server builds presence only from such people. Covering only some places of a location is
not in M3 (SQ13).

{4.1a} A location also has staffed hours: weekly stretches, with date exceptions, during which someone
is there without saying who. They count as the presence of "someone" with the farm's visit values, and
people's schedules add to them by union; a person's schedule never narrows them, only a date exception
on the hours does. A person without a schedule is not on shift and inherits nothing from the hours. A
location with no staffed hours, no schedules and no announced changes has an unknown schedule: it has
no visits, and its reminders go to the group chats only (4.9). Staffed hours count as busy presence
(17.4): someone is there, but may have no time to clear. Presence of either kind means someone who
comes to the printers when called, and every call has a price (18.2).
Since 29 November 2026 each weekday of the hours has a mode (`2026-11-29-location-hours-mode-design.md`):
on a day marked "someone may be there" the hours count only while nobody has hours of their own that day,
and once anyone has, only people count for the whole day. The screen calls the hours "working hours".

{4.1b} A weekly schedule, a person's or the staffed hours', can hold breaks: pauses that repeat every
week, such as lunch from 12:40 to 13:40 on weekdays. A break has local hours within one day and the
weekdays it falls on, and it cuts the weekly stretches on those days. A `present` exception keeps its
hours whole, so a day added by hand has no lunch break. An announced change wins over a break: "I come
12:00 to 14:00" covers the lunch hour that day. A break is a pause inside a shift, not its end. "I'm
leaving" said before lunch ends the whole day, afternoon included, and "I'll stay until 20:00" said in
the morning moves the end of the day and keeps the break. During a break the person is away, as with
`not_coming`: no visit reminder goes to them, and the planner treats the break like any other gap
between stretches (4.4).

A break is shown as its own state, "on a break until 13:40", not as "not here" (owner's decision of
13 November 2026); only the display changes. A break counts as one while the person comes back at its
end: lunch after "I'm leaving" said in the morning is no break, and neither is lunch covered by a
`coming`. A one-off break said with "Break until…" counts too: a `not_coming` said while the person is
in a stretch and lying inside that stretch. "I won't come tomorrow morning" said the evening before is
not a break, and neither is a `not_coming` that runs past the end of the shift. Breaks that touch are
one: "Break until 14:15" said at 13:00 during lunch reads "on a break until 14:15". `GET
/api/presence/breaks` lists the breaks beside the stretches of `GET /api/presence`, and the week of the
schedules page carries them as `breaks`. The app says "You are on a break until 13:40" above the quick
changes and "On a break until 13:40" on the next visit card, which names who is on a break and until when, and draws a break as a thin
pause inside the hours on the week tracks.

Example: Luna works 09:00 to 18:00 with lunch from 12:40 to 13:40. At 13:00 the farm overview says "On
a break until 13:40: Luna" instead of "Next at the farm: 13:40, Luna", and her quick changes say "You are
on a break until 13:40".

{4.1c} A stretch of a person's weekly schedule may have a flexible end: "until 18:00, maybe until 23:00".
The planner plans with the end; when the answer would change what it starts, the farm asks the person
until when they stay and offers the ends of the visits that would clear more printers. Designed in
`2026-11-14-shift-end-question-design.md` (backlog F61).

{4.2} A change is about one person's presence:

| Said | Change | Effect on presence |
|---|---|---|
| "Today I'll stay until 23:00" | `stay_until` 23:00 | the stretch they are in now ends at 23:00; said while away, a new stretch starts now |
| "I'm leaving at 18:00 instead of 20:00" | `leave_at` 18:00 | the stretch that contains 18:00 ends then; at the current time it means "leaving now" |
| "I won't come tomorrow morning" | `not_coming` 00:00 to 12:00 | that span is cut out of their stretches, splitting one if needed |
| "Lunch, back at 14:00" | `not_coming` from now to 14:00 | a one-off break: that span is cut out like any `not_coming` |
| "Tomorrow I'll be here 10 to 20" | `coming` 10:00 to 20:00 | a new stretch |
| "I'll drop by at 20:00 and 22:00" | two `coming` | two short stretches, `dropInMin` each (20 minutes by default) unless the person says otherwise |
| "I have time until 14:00", "busy" | `free` from now to 14:00, `busy` now | none: they only say whether the person has time for hassle plates (17.4) |

The answer to the question until when (4.1c) is a `stay_until` too.

Everyone changes their own presence. The permission `presence.manage`, held only by admins by default,
lets a person change anyone's. "Nobody tomorrow" for a whole location is `not_coming` for everyone who
works there and for the location's staffed hours (4.1a), and needs that permission (SQ18). Every way of
saying "I'll drop by" should ask for how long. The web app says a one-off break with "Break until…" and the bots
with `/break 14:00`; both send `not_coming` from the moment it is said. Parsing such phrases from free text stays as in spec 4.3.11.

{4.3} Visits come from the union of everyone's presence. Stretches that overlap or touch merge first into
windows, so two people on site at 14:00 share one window. A visit exists only when something is ready: a
plate that cooled, a paused print, a predicted finish. No visit is made for a window's start,
for its end or for the minimum interval, and there is no fixed grid. A visit opens at the first ready time
no visit has taken yet, or at the window's start when that time lies before the window: that is the
arrival that clears the overnight prints. It takes every ready time within the tolerance after its
opening and every ready time up to its call time, inside the same window (SQ12).

{4.4} The window's end is a boundary. It cuts the tolerance: with someone leaving at 23:00, a print ending
at 23:15 waits for the morning even with a tolerance of 20 minutes. A ready time at the end, to the
second, is still inside the window. A ready time after the last visit a window can hold waits for the
first visit of the next window, and this is where the near-miss warning of spec 2.1.8 looks. With a
cooling time (spec 4.1.8), a print counts as ended when it has cooled.

{4.5} A visit's time is when the person is called, as spec 2.1.8 computes it: the last ready time of the
group, earlier by the shortest clearing time for each printer ready before it. It is never before the
opening, never before the last visit or the visit before plus the minimum interval, and never after the
window's end: where the interval would call someone later than that, they clear on the way out. The
interval moves visits later and makes none of its own, so a print ready at 14:20 after a visit at 14:15
with an interval of 30 minutes is cleared at 14:45. The k-th printer of a visit is cleared its place in
the walk after the visit's time (4.13). The first printer of a group waits for the group, and that wait
is idle time (section 6). The interval applies only inside a window: separate visits of different people
need none between them, however close together (SQ15).

{4.6} Each visit uses the values of the people on shift. A person who has set no minimum interval or
tolerance of their own inherits the farm's through the person scale of the settings cascade (ADR 0013).
There is no switch between farm and personal values (SQ4). When two people are on site, the visit
follows the smallest minimum interval among them, so the one who comes more often wins (SQ4a). The
tolerance comes from that same person; when they tie on the interval, the larger tolerance applies
(D3). Outside an overlap each visit uses the values of whoever is there.

Example: the day shift works 13:00 to 21:30, after a morning shift that leaves at 14:00. The farm's
minimum interval is 90 minutes. If the day-shift operator sets nothing, the visits after 14:00 come at
least 90 minutes apart; if they set 60 minutes, visits may come every hour. An operator who says "call
me at most once an hour" changes what the farm prints while they are on shift.

The scheduler plans with an idle allowance of 0, so a lone finish still gets a visit of its own. The
allowance stays a rule about calling people (spec 2.1.8). Planning around it is backlog, to be tried on
the farm's history through the simulation first.

{4.7} The scheduler knows presence at least 48 hours ahead, built from the weekly schedules and date
exceptions. A print that ends after the last known window idles until the next time someone is
scheduled, never zero: idle until Monday counts as idle until Monday (SQ6). When nobody is scheduled at
all, every candidate costs the same and priority decides.

{4.8} Example with three people. The morning shift works 08:00 to 14:00, the day shift 13:00 to 21:30,
and an evening drop-in comes at 20:00 and 22:00 for 20 minutes each. Everyone uses the farm's 90
minutes and 20 minutes.

| Stretch | Belongs to |
|---|---|
| 08:00 to 13:00 | Morning shift |
| 13:00 to 14:00 | Morning shift, Day shift |
| 14:00 to 20:00 | Day shift |
| 20:00 to 20:20 | Day shift, Evening drop-in |
| 20:20 to 21:30 | Day shift |
| 22:00 to 22:20 | Evening drop-in |

The first two people make one window from 08:00 to 21:30, and the 22:00 drop-in is a window of its own,
since someone announced it. With prints ready at 10:00, 13:30 and 21:50 the visits are at 10:00 (the
morning shift), 13:30 (both) and 22:00 (the drop-in, which takes the 21:50 print). Nothing is ready at
08:00 or at 21:30, so no visit falls there.

{4.9} Each visit lists the people present at its time. That list says whom the visit belongs to and
who is reminded. The reminder is the visit reminder of spec 4.8.6. From M3 it goes to the private
chats of the people present and once to the farm's group chat, and the "I'm going" answer of spec
4.8.6a works as built. The first visit recorded ends the reminder for the rest (SQ14). A person who is
not on shift gets no reminder (D4). A visit that belongs to the staffed hours alone (4.1a) is announced
in the group chats only, and so is every reminder of a location without presence data. "The group
chat" means every group chat whose binding covers the printers concerned; until chats are bound to
locations or printers (backlog), every group chat is bound to the farm.

Redesigned on 13 November 2026, not built yet (`2026-11-13-notifications-design.md`, sections 5 and 6):
the reminder and the announcement become one message per visit, people are called in turn and earlier
than the visit's last printer, and a person on no shift who acts at the printers is asked whether they
are at the farm. 4.10 stands: their answer is an announced change, the action alone still creates no
presence.

The same shift decides two more messages (D11). A notification about a printer that names no one
reaches a private chat only while its user is on shift at the printer's location, with their own
tolerance after the shift ends (spec 4.8.9). The announcement of the next planned visit goes out some
minutes after the last work at a location, to the group chats and to the people on shift then, not to
the people of that visit (spec 4.8.10).

{4.10} A plate cleared by someone outside their presence is only an event. The printer is ready, the
loop decides for it as usual, and the clear creates no presence and no extra visit (SQ16). Check-in and
check-out stay out of M3 (spec 4.3.11).

{4.11} A presence change is an event (3.1). The visits are rebuilt and the loop runs at once. Ready
printers and reservations whose pre-heat has not begun are decided again. A reservation first gives its
parts back to demand, so it competes on equal terms with everything else, and it changes only as 3.5
allows. A printer whose bed already heats keeps its plate. A decision that changes a reservation records
the plate it replaced and the change that caused it, and the explanation says so (section 11).

{4.13} Clearing duration per printer (spec 4.3.4, uk: тривалість зняття одного принтера) is how long a
person takes to clear one printer, a range from a shortest to a longest time per person (15 seconds and
1.5 minutes by default). Its two ends serve different questions (SQ9):

- the next visit uses the shortest time and moves the time to go earlier for every printer already
  ready, so the last print ends while the person clears the others (spec 2.1.8, built);
- start planning uses the longest time. The k-th printer in the walk of a visit is free at the
  visit's time plus k times the longest time, and its next plate starts from then, so the scheduler
  never promises a start too early. A faster person starts it earlier, and the next run replans.

The walk order is the order in which the printers of a visit become ready. The overview shows it for
the next visit. A printer paused for a spool swap (4.5.7) is an action of the walk like a clear, with
its own duration: the spool change time per person, a range like the clearing duration
(`spoolChangeMinS` and `spoolChangeMaxS`, 2 and 5 minutes by default). The paused print resumes at its
place in the walk, not at the visit's time.

A paused print is a spool change only when the farm knows it waits for a spool: the pause was a runout
(the cause the farm kept for it, even after a PAUSE macro switched the sensor off), a filament change the
print asked for (M2b 6.1), or the spool the farm knows on it has nothing left. Any other pause, a jam or
one the printer gave no reason for, is a look: an action of the walk that takes a clearing time and says
the printer is paused and needs a person to see why. The paused print is planned to resume after the look,
as after a swap. Added on 2026-11-11, after a printer paused by its own firmware with no reason and more
than half of its spool left was announced as "change the spool".

## 5. Print blocks

{5.1} A print block is a window in which no new print starts. It is set on the farm, a location, a
place or one printer, and a printer is covered by every block on its chain: the farm's, its location's,
its place's and its own. A window is one-off (a start and an end; no start means "from now", no end
means "until someone lifts it") or weekly, as stretches of local time in the location's time zone. A
block on the whole farm is one window in absolute time, entered in the farm's time zone and in force on
every location at the same instants, whatever their zones. A weekly stretch whose end is at or before
its start runs past midnight. Every block has a note that
people see, such as "neighbours sleep", "planned power cut" or "moving Tiger". The scheduler never reads
the note.

{5.2} Creating, changing and lifting any block, weekly ones included, needs the permission
`blocks.manage`, which only admins hold by default. `settings.manage` is not enough. A block has no
maximum length: a limit could be dodged by lifting the block and setting it again (SQ21). There is no
built-in manager role for now (spec 12.4m).

{5.3} Inside a window no new print starts, and no setting turns that off. Everything else is the
block's policy, set when it is created:

| Field | Meaning | 0 or no means |
|---|---|---|
| `overrunMin` | a print may still run this many minutes after the window begins; the scheduler starts no plate expected to end later than that | prints must end before the window |
| `preheatBeforeEndMin` | pre-heat may begin this many minutes before the window ends, so the print begins as it ends | no pre-heat inside the window |
| `autoStartAfter` | when the window ends, the scheduler starts reserved prints by itself | each reserved print waits for a start confirmation |
| `measurementsAllowed` | an automatic bed measurement may run inside the window (bed level 6.7) | no measurement inside the window |

{5.4} A start confirmation is an explicit action that releases a reserved print: a button in the web
app or the bots, or a G-code file or macro on the printer. It needs `printers.operate` (D5). A visit
never starts a print, and neither does a person merely being there: a reservation that does not start
by itself waits for the confirmation, whenever it comes (SQ29). The wait counts as idle time from the
window's end. A confirmation freezes the reserved plate: the person checked that start, so a later run
that finds a better plate changes nothing and only says so on the printer ("a better plate is
available, confirm again").

{5.5} For every printer the scheduler:

- starts nothing inside a window, and stops a pre-heat that has not sent its print yet when a window
  comes into force, unless the window allows pre-heat at that moment (SQ20);
- before a window, starts only plates expected to end a margin before the window's start plus its
  overrun, so a shorter plate fills the time and a long one waits. The margin is 5% of the plate's
  duration but at least 10 minutes, a farm setting (SQ26);
- when nothing fits, reserves a plate for after the window, by its policy: pre-heating in its last
  minutes and starting at its end, or waiting for a start confirmation. A window without an end
  reserves nothing, and the printer waits with the block as its reason;
- never stops a running print;
- counts no blocked time as idle, because nobody could have used it.

{5.6} Windows that overlap or touch on one printer's chain merge into one stretch, which takes the
strictest policy of its windows field by field: the smallest overrun, the smallest pre-heat, a start
by itself only when every window allows it, and a measurement only when every window allows it. A narrower level cannot loosen a broader one (SQ28). A
printer that should print while the room may not, such as one in a closed cabinet, gets this by putting
the block on the place where the others stand instead of on the farm.

{5.7} Warnings (SQ25, SQ30). The scheduler only warns and suggests:

- When a block is created, the scheduler says at once which running prints will not end before the
  window's start plus its overrun, and suggests what a person can do: drop some parts of the plate, or
  speed the print up (spec 12.4n).
- When the expected end of a running print later moves past that point, the dashboard shows a large red
  warning naming the printer and the block.
- A window that begins soon is announced on the dashboard only ("the cut starts in 30 minutes, nothing
  new will start"). It sends no notification.
- An open block sends no reminders, even when it was forgotten after an outage (SQ24). It shows on
  every screen with its note and who set it.

{5.8} Announcements. Creating, changing or lifting a block notifies nobody by default. Whoever does it
chooses the recipients:

- nobody (the default);
- the people on shift during the window;
- everyone who works at that location;
- admins only;
- people picked by hand;

and, separately, whether to post it in the farm's group chat. The message names who did it and the
note. The clearing hold (spec 4.2.15) offers the same choice from M3, with the same default (SQ21).

{5.9} Lifting a block, a window ending and a start confirmation are events (3.1): the loop runs again
at once.

{5.10} Blocks and printer modes. `manual` is a person's direct switch: the printer works normally and
the queue leaves it alone. `out_of_service` means broken or under maintenance, and leaving it sets the
needs-check latch (spec 4.1.4). A block on one printer complements both: it carries a note and times,
can be planned ahead, works at any level, and sets no latch when it ends (SQ22). A printer that gets
taken apart still goes `out_of_service`.

{5.11} Blocks and the clearing hold. The clearing hold (spec 4.2.15) keeps finished prints on the beds:
"plate cleared" asks first and nobody is called. A print block keeps clearing working and only stops new
prints. Both leave running prints alone, and a farm may have both at once.

{5.12} Blocks and the next visit. Blocks change no presence, so visits stay as they are, but they change
what a visit is worth:

- For a printer that cannot start until a block ends at T, the next-visit planner predicts the idle
  time after T if nobody can clear the printer then. If that idle is above the idle allowance, the
  printer is to be cleared before the block, so it starts by itself after it. Otherwise nobody is called
  early for it (SQ27): a printer that may not start before 07:00 gains nothing from being cleared at
  23:00.
- Whether a finished print on a blocked printer counts toward calling people is the farm setting
  `blockedPrintsCall`, no by default. Until the block ends, the visit lists such printers as
  "blocked"; after it ends they are ordinary ready printers (SQ23).
- A printer waiting for a start confirmation counts like any other ready printer: its idle time follows
  the idle allowance and the tolerance, and a person is called as usual (SQ30).

Example: Luna finishes a print at 22:30 inside a block from 22:00 to 07:00, and nobody is there before
07:00. With `blockedPrintsCall` off, Luna does not count and the visit lists it as blocked. With it on,
Luna counts as ready from 22:30 and the planner may call someone for it under the idle allowance. From
07:00 Luna is an ordinary ready printer either way.

{5.13} The examples of the earlier drafts are policies of this one model:

| Example | Window | Overrun | Pre-heat before end | Starts by itself |
|---|---|---|---|---|
| Night at home, "neighbours sleep" | weekly, 22:00 to 07:00 | 0 | 10 or 20 min | yes |
| Planned power cut, batteries for 30 minutes | once, 14:00 to 16:00 | 30 min | 0 | no |
| Moving one printer, "moving Tiger" | once, from 14:00 until lifted | 0 | 0 | no |
| Power gone now, "power outage" | once, from now until lifted | 0 | 0 | nothing is reserved (5.5) |

{5.14} Night at home. Eight printers are cleared overnight on an inverter that heats four beds at once,
with ten-minute pre-heats, under the block from 22:00 to 07:00:

| Pre-heat before end | Beds heat | Prints begin |
|---|---|---|
| 0 | four at 07:00, four at 07:10 | four at 07:10, four at 07:20 |
| 10 min | four at 06:50, four at 07:00 | four at 07:00, four at 07:10 |
| 20 min | four at 06:40, four at 06:50 | all eight at 07:00 |

The power hold covers only the heat-up, so with 20 minutes the first four beds wait warm while the
next four heat. A pre-heat begun at 06:45 under the 10-minute policy is stopped and moved to 06:50; one
begun at 06:50 stays.

{5.15} Planned power cut from 14:00 to 16:00 with 30 minutes of overrun, so prints must end by 14:30
less the margin. With the margin set to 0 and a ten-minute pre-heat from 10:00, a plate of 4 h 20 min
ends at 14:30 and may start; one of 4 h 21 min may not. With the default margin and printing from
10:00, a plate of 4 h 10 min needs 12.5 minutes and ends at 14:10, so it may start; one of 4 h 20 min
needs 13 minutes and would end at 14:20, after 14:17, so it may not. The cut does not start prints by
itself, so a plate reserved for after it waits for a start confirmation, and from 16:00 the wait counts
as idle time.

{5.16} Overlap. Every day from 22:00 to 07:00 (no overrun, 20 minutes of pre-heat, starts by itself),
and on Friday a planned cut from 06:00 to 08:00 (30 minutes of overrun, no pre-heat, no start by
itself). On Friday morning they make one stretch from 22:00 to 08:00 with no overrun, no pre-heat and
no start by itself. A printer cleared at 23:00 gets a plate reserved for after 08:00, and the
reservation waits for a start confirmation.

## 6. Idle versus priority

{6.1} The cost of a candidate is the idle time it leads to:

- the wait from the end of the print until it is cleared, at its place in the walk of the visit that
  clears it;
- plus, when the spool runs out mid-print, the wait from the runout until the visit that swaps it
  (the sensor pauses the print, spec 4.5.7), as section 8 allows;
- plus the idle time of the plate likely to follow (6.6);
- plus the time these plates spend on pre-heat, start mesh and cooling (18.10);
- plus the price of every visit these plates add (18.3).

Waiting for a power slot is not part of the cost: every candidate on that printer waits the same.
Blocked time is not part of it either (5.5).

{6.2} Ranking, highest first:

1. a plate that serves an order whose forecast misses its deadline (6.8); among these, a plate whose
   every part goes to orders at risk first (9.7);
2. queue priority, then order priority (1 is highest), of the highest-priority order the plate serves
   from the printer's queues (9.6);
3. cost;
4. a part that another printer finishes in the same visit (spec 4.3.16), as a tie-break only (SQ11);
5. the smallest surplus over the remaining demand of every order the plate serves (spec 4.3.6, 9.2);
6. the plate that gives the orders more parts, so one clear brings more (18.5);
7. the plate id, so the result is stable.

A plate's hassle and whether someone free is on site change this order (17.5).

{6.3} The rule. A lower-priority candidate replaces the current pick when it saves at least N of idle
time against it (spec 4.3.3; N is `swapThresholdMin`, 2 hours by default). Within one priority the
cheaper candidate already ranks first. N weighs idle time alone: the price of visits (18.3) decides
only between candidates of one priority.

{6.4} Delay is measured at the visit that clears the higher-priority parts, not at the end of the
print (SQ1). A lower-priority plate may go first for free when the higher-priority plate, printed
after it, is still taken by the same visit as it would be if it started now. N applies only when the
higher-priority parts would move to a later visit. Section 10 shows this on Ginger.

{6.5} How the walk down the list goes is the setting `swapStrategy` (SQ2):

- `step_by_step` (default): start from the top-ranked candidate and walk down; each step down has to
  save N against the current pick on its own;
- `cheapest_saving`: take the cheapest candidate that saves at least N against the top-ranked one,
  and skip the steps between.

Example with N = 2 hours:

```text
                       idle after the print
Wand handles   (1.1)   ########   8 h   top-ranked
Laser mice     (2.1)   ######     6 h   saves 2 h against handles
Post base      (2.2)   #####      5 h   saves 3 h against handles, 1 h against mice

step by step     handles -> mice (saves 2 h) -> stop, post base saves only 1 h more   prints mice
cheapest saving  against handles: mice saves 2 h, post base 3 h; post base is cheaper  prints post base
```

Step by step keeps priority stronger and each skip explains itself in one line. Cheapest saving goes
for the largest gain once any gain clears N. The settings screen shows both with this example, drawn
as a timeline.

{6.6} One-step lookahead (spec 4.3.5). For each candidate the scheduler asks what the printer would
most likely print after the visit that clears it, with the same rule but without further lookahead,
and adds that plate's idle time to the cost. The plate that follows waits for power behind the plates
expected to follow on printers that chose earlier in the same run; these expected holds never delay a
real start. Only one plate is looked at
(SQ7); it is shown as "likely" and never promised. The lookahead earns its keep in two cases:

- A short plate that ends before the last visit lets a long plate start before closing. A slightly
  longer plate that ends with nobody waiting looks better alone (no wait), but loses once the ten-hour
  plate after the first is counted.
- A swap that looks like a big saving can turn out small once the next plate is counted. In section 10
  the small printers save 1 h 40 min, not 8 h 15 min.

Two candidates and their likely followers can cover spans of different length, so every candidate's
chain is played on to a common end (17.9).

{6.7} Nothing replaces an order whose deadline is at risk, except another order at risk (SQ3). Between
two plates that both serve an order at risk, the one that ranks lower by 9.7 replaces the other only by
saving N, as a step down in priority does. N set to
infinity turns the rule off and leaves pure priority; N set to 0 makes the scheduler minimise idle time
and use priority only to break ties.

{6.8} Deadline forecast. The scheduler plays the queue forward with the same rule and the known visits,
and flags an order when its last part lands after the deadline less a margin (SQ8). The margin is
`deadlineMarginPct` of the work still left on the order, 20% by default, which the farm sets and an
order can override; it absorbs a printer failing along the way. It warns the owner ahead, by
`deadlineWarningLeadH` (24 hours by default, D6), which the farm sets and an order can override. Each
order's verdict is computed without the boost its own flag would give it, so a flag does not flap; a
flag stays until the order is done or its deadline has passed, and clears only when the replay without
the boost makes it with the margin. The replay allocates every plate as 9.5 does, so a combined plate
brings each order it serves closer to done.
Spreading the remaining work evenly over the fitting printers is not enough: in the draft's
simulation such a forecast flagged an order only after a day of other work and the order missed its
deadline.

## 7. Power budget and staggered starts

{7.1} A printer holds its start cost from the start of its pre-heat until its bed reaches the target
(spec 4.4.1). For planning, the hold lasts the printer's pre-heat time. A bed measurement holds a slot
the same way while it heats (bed level 6.4).

{7.2} The earliest slot is the first moment at or after now when the printer's cost fits under the
source's capacity for the whole pre-heat, counting the farm's heat-ups under way and the slots handed
out earlier in the same run. Heat the manager did not start is not counted (spec 4.4.3). A start whose
run is open but has not claimed its power yet, because it still sends its file or waits for the slot,
counts as a heat-up from now: otherwise a run in that gap would see the slot as free and give it to another
printer, and the next run would take it back.

{7.3} A staggered start moves the print's end, and with it the visit and the idle time. The scheduler
plays every candidate forward from the printer's slot, not from now (spec 4.3.12). In section 10 the
large printers pre-heat ten minutes after the small ones, which is why their plates end at 21:50 and
not 21:40.

{7.4} Slots in a plan are a forecast. The power budget still enforces the limit when it is time to heat
(spec 4.4.1): if a person started a heat-up through the manager meanwhile and it took the slot, the
printer waits and the next run replans.

## 8. Spools

{8.1} A candidate must match the loaded filament, material and colour. A printer with no loaded filament
matches no plate and waits with that reason.

{8.2} The scheduler uses the low end of the remaining-weight estimate (spec 4.5.4). When that is less
than the plate needs, it predicts a runout at the matching share of the print. After the swap it assumes
a full spool. An unknown remaining weight counts as enough.

{8.3} How a runout weighs against priority is the farm setting `runoutPolicy` (SQ10). Whether to use
up a spool or leave a stub is a separate choice, with levels below the farm (17.6).

- `product_first` (default): the wait for a swap is idle time like any other, so a plate that fits the
  spool wins only where the rule of 6.3 says so;
- `spool_timing_first`: a plate that runs out when nobody is there to swap the spool is a last resort,
  a candidate only when nothing else fits.

A day flagged "avoid runouts" (spec 3.13) switches `spool_timing_first` on for that day.

The two differ only when the wait for a swap is shorter than N. Example with N = 2 hours: wand handles
(1.1) would run out at 07:00, with nobody there until 08:00, and laser mouse shells (2.1) fit the spool
and leave about as much idle time otherwise. Product first keeps the handles, because one hour of
waiting is less than N, and the printer waits an hour for a spool. Spool timing first prints the mice,
and the handles wait for a spool that lasts. Had the handles run out at 23:47, both would print the
mice: eight hours of waiting is more than N.

{8.4} Runout advice ("change it now", "leave it", spec 4.5.7) comes from the visit that would swap the
spool, uses the same idle model and is a separate output of the visit forecast.

## 9. Parts and demand

{9.1} Same-part visits (spec 4.3.16) are a tie-break: among candidates with equal priority and equal
cost, the plate whose parts another printer finishes in the same visit wins. In the daytime, when
someone clears every finish within the tolerance, most costs are zero, and this tie-break decides often.

{9.2} Surplus (spec 4.3.6) is the next tie-break: a plate of two mouse shells beats a plate of eight
when two are left. Surplus is what the plate's allocation leaves to no order (9.5).

{9.3} Each choice consumes the remaining demand of every order in its allocation at once, so the next
printer in the same run sees what is left (spec 4.3.13: work in progress counts).

{9.4} Balanced kits and part by part (spec 4.3.7) are one more ranking key, between priority and cost.
The engine reads it for every order of a queue set to balanced kits; for a standing need it counts
the kits missing to the stock target (17.10).

{9.5} Allocation. People print in kits, so one plate may yield parts that several orders need: a cat
wand handle and a scratching post base on one bed (spec 4.3.18). For a candidate on a printer, the
engine hands out each part the plate yields, count by count:

1. to orders from the queues the printer serves, then to the other orders of the farm;
2. within each group, to orders whose deadline is at risk first, then by queue priority, order
   priority and the order's age, the order in which batches take stock (spec 4.3.15);
3. each order taking at most its remaining demand of that part, and only parts its colour rules accept
   for the loaded spool (M2a design 7).

A part may split: of six A clips, two go to the cat wands and four to the next order that needs them.
What is left goes to no order and is the plate's surplus. A plate whose allocation gives nothing to an
order of the printer's queues is no candidate. Orders outside the printer's queues take parts only so
that no other printer prints them again; they never make a plate a candidate or set its rank. Example:
Luna serves only the queue "Wands". The plate "handle + post base" gives its handle to the cat wand
order and its base to the scratching post order in the queue "Posts", which Tiger prints, so Tiger does
not print that base a second time.

The allocation is fixed when the start is chosen. A reservation keeps it, and the dispatch job turns it
into batches when it creates the run (M2b design 11.1). A busy printer's run carries its allocation, and
M2a counts it in each order's demand as running work (M2a design 3.1), so the engine never consumes a
running print again.

{9.6} A plate that serves several orders ranks by the highest priority among the orders of the
printer's queues it serves (owner, 2 November 2026). Example: "handle + post base" serves the cat wands
(priority 1.1) and the scratching posts (2.1), so it ranks as 1.1, level with "Wand handles x4". Cost,
same-part visits and surplus then decide between them as for any two plates of one priority. When an
order the plate serves is at risk, that order ranks it, as the allocation order of 9.5 already puts it
first; explanations call the order that ranks a plate its lead order.

{9.7} When an order's forecast misses its deadline, a plate whose every part goes to orders at risk
ranks above a plate that spends part of its bed on orders that are on time or on no order (owner, 2
November 2026). Surplus counts of a part the late order needs do not spoil it: "Wand handles x4" when
two handles are left still counts. With two orders at risk, a plate that serves only those two counts
too. The plate has to fit the printer now; the printer does not wait for it. Both plates still rank
above every plate that serves no order at risk, and the lower one replaces the higher one only by
saving N (6.7).

Example: the cat wands are at risk. On Luna, "Wand handles x4" ends at 23:15 and idles until 08:00
(8 h 45 min); "handle + post base" ends at 22:40 and is cleared in the 23:00 visit. Handles x4 ranks
first. The combined plate saves 8 h 25 min, more than N of 2 hours, so it goes first. With N at 10
hours, handles x4 prints.

{9.8} Explanations name every order a plate serves and what each gets. The order that set the rank
comes first.

## 10. Worked example

{10.1} The farm: eight printers on one inverter that heats four beds at once, each pre-heat ten minutes.
Luna, Mittens, Socks and Tiger have large beds; Ginger, Nala, Pumpkin and Smokey have small ones. Every
printer serves both queues and has orange PLA loaded.

| Queue (priority) | Order (priority) | Plate | Time | Fits |
|---|---|---|---|---|
| Wands (1) | Cat wands (1): 32 handles left | Wand handles x4 | 3 h 15 min | all |
| Toys (2) | Laser mice (1): 48 shells left | Laser mouse shells x8 | 1 h 30 min | all |
| Toys (2) | Scratching posts (2): 4 bases left | Scratching post base | 10 h | large beds |

{10.2} The operator clears all eight printers at 20:00 and stays 20 minutes, comes back from 22:00 to
23:00, and is there from 08:00 the next day. Minimum interval 90 minutes, tolerance 20 minutes, N = 2
hours, step by step. The visits that matter are at 22:00 and 08:00, and the window of 22:00 lasts to
23:00. To keep the times round, clearing takes no time here; with the default clearing duration (4.13) the plates that
follow at 22:00 start up to a few minutes later.

{10.3} The small printers have two candidates each and the large ones three, so the small ones choose
first and take the four power units at 20:00. The large ones pre-heat at 20:10.

{10.4} Ginger, a small printer:

| Candidate | Ends | Cleared | Idle | Likely next | Next idle | Cost |
|---|---|---|---|---|---|---|
| Wand handles (1.1) | 23:25 | 08:00 | 8 h 35 min | handles at 08:00 | 0 | 8 h 35 min |
| Mouse shells (2.1) | 21:40 | 22:00 | 20 min | handles at 22:00, ends 01:25 | 6 h 35 min | 6 h 55 min |

Mouse shells first save 1 h 40 min, less than N, yet the swap is free: the handles that follow them end
at 01:25 and are still cleared at 08:00, the same visit as before, so the higher-priority parts lose no
time (6.4). Ginger prints the mouse shells and the handles follow at 22:00.

{10.5} Luna, a large printer:

| Candidate | Ends | Cleared | Idle | Likely next | Next idle | Cost |
|---|---|---|---|---|---|---|
| Wand handles (1.1) | 23:35 | 08:00 | 8 h 25 min | handles at 08:00 | 0 | 8 h 25 min |
| Mouse shells (2.1) | 21:50 | 22:00 | 10 min | post base 22:10, ends 08:20 | 0 | 10 min |
| Post base (2.2) | 06:20 | 08:00 | 1 h 40 min | handles at 08:00 | 0 | 1 h 40 min |

The walk goes from handles to mouse shells (8 h 15 min saved, more than N) and stays there: the post
base costs more than the shells. At 22:00 the same rule puts the post base on Luna. The small printers
take the four power units at 22:00, so Luna pre-heats at 22:10 and the post base runs until 08:20. The
48 mouse shells make six plates: four on the small printers, one on Luna and one on Mittens. Socks and
Tiger find no mouse plate left, so their walk goes from handles to the post base (6 h 45 min saved).

{10.6} Result at 20:00:

| Printers | Pre-heat | Plate | Ends | Cleared | Then |
|---|---|---|---|---|---|
| Ginger, Nala, Pumpkin, Smokey | 20:00 | Laser mouse shells x8 | 21:40 | 22:00 | handles 22:00 to 01:25, cleared 08:00 |
| Luna, Mittens | 20:10 | Laser mouse shells x8 | 21:50 | 22:00 | post bases, pre-heat 22:10, end 08:20 |
| Socks, Tiger | 20:10 | Scratching post base | 06:20 | 08:00 | handles from 08:00 |

{10.7} Presence changes on the same farm. Tiger is cleared at 20:00, and someone printing by hand holds
the whole inverter until 20:10, so Tiger's pre-heat is reserved for 20:10. Tomorrow the morning shift
works 08:00 to 14:00 and the day shift 13:00 to 21:00.

| Day shift tonight | Tiger reserves at 20:00 | Said at 20:05 | Tiger at 20:05 |
|---|---|---|---|
| until 21:00 | post base, ends 06:20, cleared 08:00, cost 1 h 40 min | "I'll stay until 23:45" | wand handles, end 23:35, cleared as they end, no idle |
| until 23:00 | mouse shells, end 21:50, cleared 23:00, then a post base | "I'm leaving at 21:00" | post base, because the shells would now wait until 08:00 |

A change that moves no choice, such as staying until 21:10, keeps the reservation, and the explanation
does not mention it. A printer that began heating at 20:00 keeps its mouse shells through "leaving at
21:00".

{10.8} Print blocks on the same farm. At 20:00, with a block from 22:00, Tiger gets laser mouse shells
that end at 21:40. The post base (06:10) and the wand handles (23:25) are left out. The shells are
cleared at 07:00. They stood 9 h 20 min, of which 9 h fell in the block, so they cost 20 minutes of
idle time. At 21:00 nothing ends before 22:00, so Tiger gets a post base reserved for 07:00, and it
starts by itself.

## 11. Explanations

{11.1} Every start decision carries structured reasons: the rule that decided (only option, priority,
idle swap, free swap at the same visit, deadline, the farm plan of 18.4), the chosen plate with its forecast, the plate likely
to follow, the power wait, the block that limited the choice, the reservation it replaced and why, and
every candidate passed over with why and by how much. The web app and the bots build translated text
from this structure (spec 4.3.8).

{11.2} Luna's decision from section 10, in English:

```text
Luna: Laser mouse shells x8 (Laser mice, priority 2.1), pre-heat at 20:10
ends 21:50, cleared 22:00 (idle 10 min)
then likely Scratching post base until 08:20 (idle 0 min)
waits 10 min for a power slot in Inverter
skipped Wand handles x4 (Cat wands, priority 1.1): would end at 23:35 and idle 8 h 25 min; this choice saves 8 h 15 min
```

Ginger's, where the swap is free:

```text
Ginger: Laser mouse shells x8 (Laser mice, priority 2.1), pre-heat at 20:00
ends 21:40, cleared 22:00 (idle 20 min)
then likely Wand handles x4 until 01:25 (idle 6 h 35 min)
skipped Wand handles x4 (Cat wands, priority 1.1): still cleared at 08:00 after this plate
```

A plate for two orders:

```text
Luna: Handle + post base (Cat wands, priority 1.1: 1 handle; Scratching posts, priority 2.1: 1 base), pre-heat at 19:40
ends 22:40, cleared 23:00 (idle 20 min)
passed over Wand handles x4 (Cat wands at risk, priority 1.1): would end at 23:15 and idle 8 h 45 min; this choice saves 8 h 25 min
```

A plate chosen over one with less idle time, and a plate the farm plan chose (section 18):

```text
Luna: Laser mouse x3 (Laser mice, priority 1.1), pre-heat at 11:00
ends 17:30, cleared 17:50 (idle 20 min)
passed over Laser mouse x1 (Laser mice, priority 1.1): it would idle 15 min less but add 2 more visits and spend 20 min more on pre-heat, start mesh and cooling

Tiger: Laser mouse x3 (Laser mice, priority 1.1), pre-heat at 11:00
chosen for the farm as a whole over Laser mouse x1: 0 visits until 17:50 instead of 2
ends 17:30, cleared 17:50 (idle 20 min)
```

A changed reservation and a block read:

```text
Tiger: Wand handles x4 (Cat wands, priority 1.1), pre-heat at 20:10
changed from Scratching post base after a presence change: Day shift stays until 23:45

Tiger: Laser mouse shells x8 (Laser mice, priority 2.1), pre-heat at 20:00
left out for print block 22:00 to 07:00 (neighbours sleep): Scratching post base would end 06:10; Wand handles would end 23:25
```

{11.3} A wait has one reason, shown on the printer. Showing the order side ("why has the scratching post
not started") needs the passed-over entries collected per order; that is later UI work.

## 12. Settings

{12.1} Every setting follows the settings cascade (ADR 0013): it names its scale, the levels where it can
be set, a default, and a description that the screen shows next to the control. New settings:

| Setting | Scale and levels | Default | Description |
|---|---|---|---|
| `swapThresholdMin` (N) | equipment: farm, location, place, printer | 120 | How much idle time a lower-priority plate must save to go first (6.3). |
| `swapStrategy` | equipment: farm, location, place, printer | `step_by_step` | How the scheduler walks down the candidates, with the example of 6.5; `priority_only` turns the rule of 6.3 off and leaves pure priority (the setting of 6.7). |
| `reservationMinSavingMin` | equipment: farm, location, place, printer | 15 | How much a new choice must save to replace a reserved plate; a deadline or a presence change skips it (3.5). |
| `runoutPolicy` | farm only | `product_first` | Product first or spool timing first, with the example of 8.3. |
| `blockMarginPct`, `blockMarginMin` | farm only | 5, 10 | How far before a block's start plus its overrun a plate must end (5.5). Shown as one control. |
| `blockedPrintsCall` | farm only | no | Whether a print that finished on a blocked printer counts toward calling people (5.12). |
| `deadlineWarningLeadH` | order: farm, order | 24 | How long before a forecast miss the owner is warned (6.8). |
| `deadlineMarginPct` | order: farm, order | 20 | How much of the work left an order must finish ahead of its deadline before it counts as on time (6.8). |
| `preheatMin` | catalog: farm, profile, printer | 10 | How long the bed takes to heat for a print, a conservative value the printer is guaranteed to stay within, never less (7.1). |
| `startMeshMin` | catalog: farm, profile, printer | 3 | How long the printer's own bed mesh at the start of a print takes, which the slicer's estimate leaves out; conservative, guaranteed, never less. Added to every plate's duration. |
| `dropInMin` | farm only | 20 | How long a drop-in lasts when the person does not say (4.2). |
| `spoolChangeMinS`, `spoolChangeMaxS` | person: farm, user | 120, 300 | The shortest and longest time a person takes to change a spool (4.13). Shown as one control, like the clearing duration. |
| `fullSpoolG` | farm only | 1000 | The weight assumed for a new spool after a swap when Spoolman does not say (8.2). |
| `visitCostMin` | person: farm, user | 120 | How many minutes of printer idle time one visit to the printers is worth; 0 makes visits free and leaves the farm plan out (18.2). |

{12.1a} A printer takes each setting of 12.1 from its own levels: the value that the printer's
settings route (`GET /api/printers/:id/settings`) gives, resolved over the printer, its place, its
location, its profile and the farm as the setting's levels allow. No decision combines the values of
several printers, since every decision is about one printer. For example, with the farm's swap
threshold at 120 minutes and the location "Cattery" at 60, Luna and Mittens in the Cattery take 60
and Tiger in another location takes 120. Decided by the owner on 3 November 2026; plan
`docs/superpowers/plans/done/2026-11-03-scheduler-settings-per-printer.md`.

{12.2} Settings the scheduler reads that exist already: the minimum interval, tolerance and idle
allowance of the next visit, which are also the visit values (person scale, spec 9.4a, D2); the planner
takes the idle allowance as a visit value, and the scheduler sets it to 0 (4.6); the
clearing duration per printer (person scale, spec 4.3.4); the cooling time (spec 4.1.8; catalog scale
once model and printer settings exist); `onMyWayTimeoutMin` (spec 4.8.6a); and the maximum idle time
after a runout for runout advice (spec 4.5.8).

{12.3} Later, from history instead of the settings (backlog, in the owner's words): the heat-up time
of each printer measured from its own heat-ups, counted from the mean temperature of a switched-off,
cooled printer (where the temperature stopped falling, which amounts to the room's mean temperature
over about a month; there is enough data for that); the start mesh time per file, or from the nearest
file with similar X and Y extents. The settings of 12.1 stay as the fallback. The print time itself
comes from history as well, per plate version (17.7).

## 13. Permissions

{13.1} New permissions, held only by admins by default:

- `blocks.manage`: create, change and lift print blocks of every kind (5.2);
- `presence.manage`: change anyone's presence, including "nobody tomorrow" for a location (4.2);
- `locations.manage`: create, change and delete locations and their staffed hours;
- `power.manage`: create, change and delete power sources and set a printer's start cost (section 7).

Permissions are cheap: a thing of its own gets its own permission rather than sharing one, and the list
does not grow by one per button.

{13.2} Changing one's own presence and confirming a start need `printers.operate` (4.1, 5.4).

{13.3} `scheduler.mode` switches the scheduler between `on` and `shadow` from the farm page. The admin
and operator roles hold it by default; turning the scheduler off or back on from off stays a farm
setting behind `settings.manage`. Added on 16 November 2026, see the scheduler switch design
(`2026-11-16-scheduler-switch-design.md`).

## 14. Failure modes

{14.1} ETA drift. Prints end late and miss their visit. The loop replans on every event and on the slow
tick, and the visit forecast tells the bots. A reserved plate can change until its pre-heat begins.

{14.2} The operator does not come, or comes late. Nothing unsafe follows: plates stay on the beds and
nothing starts. Only the quality of the choices suffers, and the next run uses the actual clear time.

{14.3} Unannounced changes. Someone stays late or leaves early without saying so. Plates still get
cleared by whoever is there, but the plan aims at visits that do not exist. The scheduler does not guess
(4.10). In the draft's simulation, hearing announced changes saved about a tenth of the idle time
against a plan that ignored them.

{14.4} Thrashing. Without the minimum saving of 3.5, a replan every few minutes could switch a printer
between plates while it waits for power.

{14.5} Wrong spool estimates. Spoolman tends to over-count usage (spec 4.5.4), so the scheduler predicts
runouts that do not happen. That costs a worse choice now and then, never a failed print: the sensor
still pauses a real runout.

{14.6} Power outside the plan. A start a person sent through the manager takes units the plan counted on.
The budget delays the planned start (spec 4.4.1) and the next run replans. A print started outside the
manager takes no units (spec 4.4.3), so the source can carry more than its capacity while it heats.

{14.7} Starvation. A low-priority queue may wait for days behind a large high-priority order. Fair share
stays out (spec 4.3.10); deadlines are the escape, and the simulation on real history can measure the
wait.

{14.8} A forgotten block. After an outage nobody lifts the open block, and the farm stands still while
everything looks fine. The block shows on every screen with its note and who set it (5.7).

{14.9} A print that runs past the overrun. The plan uses the expected end, and a print that runs long
can still be printing after the window's start plus its overrun. The scheduler warns (5.7) and never
stops it. The margin of 5.5 makes this rare.

## 15. Designer's calls

The owner approved D2 to D7 on 28 October 2026. D1 is the shape of these documents and waits for the
review of this design.

{D1} The scheduler gets this document of its own, and the spec's sections 4.3, 4.4 and 4.5.7 keep the
rules short and point here, so the main spec stays readable.

{D2} Planned visits and the next visit use the same minimum interval and tolerance settings (spec 9.4a),
not a second pair.

{D3} In an overlap the tolerance comes from the person whose minimum interval is in force; on a tie,
the larger tolerance applies (4.6).

{D4} From M3 the visit reminder goes only to the people on shift and the group chat; a person who is
not on shift gets none (4.9).

{D5} A start confirmation needs `printers.operate`, the same permission as clearing a plate (5.4).

{D6} The deadline warning lead time defaults to 24 hours (6.8).

{D7} The permission names `blocks.manage` and `presence.manage` (13.1).

{D8} On 30 October 2026 the owner settled the open calls of the implementation plan
(`docs/superpowers/plans/done/2026-10-30-m3-scheduler.md`, "Holes found"): staffed hours of a location
(4.1a), the drop-in and spool change settings (4.2, 4.13), the farm block's zone (5.1), the frozen
confirmation (5.4), the deadline margin (6.8), the settings of 12.1 added that day, the permissions of
13.1, and the latch after any restart or reconnect (spec 4.1.4).

{D9} On 2 November 2026 the owner settled plates for several orders (9.5 to 9.8) and accepted these
calls of the designer: orders outside the printer's queues take parts but never set a rank (9.5); a
plate counts as one for the late order when every part type goes to orders at risk, surplus counts
allowed (9.7); a lower-ranked plate at risk replaces a higher one only by saving N (6.7); and no new
ranking key: cost, same-part visits and surplus decide between plates of one priority (9.6).

{D10} On 5 November 2026 the owner replaced rounds with planned visits (ADR 0017, the rounds review).

{D11} On 9 November 2026 the owner decided that private chats follow shifts: printer notifications
that name no one reach a private chat only while its user is on shift, while the app and the group
chats keep everything (spec 4.8.9). The announcement of the next planned visit waits for the last
work at the printers plus a delay and goes to the people on shift then (spec 4.8.10). Answering "I'm
going" sends the others a new message, not only an edit (spec 4.8.6a).

{D12} On 12 November 2026, in section 17, the designer made these calls for the owner to confirm in
review: an order whose deadline is at risk still goes before a hassle plate (17.5); presence without a
mark is busy, the staffed hours included (17.4); hassle has three levels that a person sets on the plate
(17.3); and the switch for every printer at once (spec 4.1.12) leaves printers out of service and
latched printers as they are.

{D13} On 12 November 2026, building section 17, the designer made these calls for the owner to confirm
in review: calm and normal plates rank alike (17.5); a plate ranks as free-time work when a free
stretch covers the moment its bed starts to heat; the limit of 17.6 is `runoutIdleMaxMin`, and a plate
past it plays with the spool changed first and waits for a person; the lookahead plays every chain on
to the latest two-plate end, at most eight plates more (17.9); and balanced kits rank standing needs
too, against their stock targets (17.10).

## 16. Left to the builder

{16.1} The grouping of ready times into visits, within 4.3 to 4.7, is `planVisits` in
`packages/core/src/visit.ts`.

{16.2} How the deadline forecast replays the queue (6.8), as long as it uses the rule of section 6 and
the known visits.

{16.3} Where the start confirmation lives in the web app and the bots, and the name of the G-code macro.

{16.4} The look of the dashboard warnings of 5.7 and of the timeline on the settings screen (6.5),
through the design process of ADR 0010.

## 17. What the farm's own starts showed

{17.1} On 12 November 2026 the owner's starts of one week were replayed through `decide`: for every
start, the farm as it was at that moment, and the plate the engine would have chosen. The engine chose the person's plate for about one start in seven, most of them long
plates for the night. The owner explained the rest the same day, and this section records the
decisions. They change the sections they name; the details are left to the plan that builds them.

{17.2} Standing need. An order can stand for a need without an end: its quantity is a placeholder, and
the farm prints for it until a person stops it. Its demand is not capped by its open batches. Each
part of it has a stock target in kits ahead ("feather clips for 100 wands ahead"), and a button sets
the target to the rest of the order. The scheduler prints a part while its stock, plus what runs,
stays below the target. The order model of the M2a design (2.6 and 3.2) changes with this.

Example: the cat wand order is a standing need with a target of 100 kits. There are 190 feather clips
and 70 handles in stock. Clips are 90 kits ahead and stop at 100; handles are the part that keeps the
order from completing kits.

{17.3} Hassle (uk: «морока»). Every plate has a hassle level: calm, normal or hassle. It says how much
of a person's attention the plate takes per hour of print. What decides it is how often someone has to
run to the printer; parts that are fiddly to take off and sort add to it. A wand handle that prints for
2 h 20 min is calm. Feather clips x10 that print in 50 min and have to be picked off and counted are
hassle. A person sets the level on the plate.

How it was built (12 November 2026): the level is a column of the plate, normal by default, set on
the plate page with a three-way choice by someone with `catalog.manage` and shown in the plates list
as a small mark when it is not normal. The catalog input carries it as `SchedulerPlate.hassle`.

{17.4} Free or busy. Someone on site is either free, with time for hassle, or busy with other work.
A weekly schedule, a person's or the staffed hours', says in which hours it is free, and a quick
change with an end overrides it: "I have time until 14:00", "busy". Without a mark, presence is busy.
Staffed hours stay busy unless marked: someone is there, but may have no time to come and clear.

How it was built (12 November 2026), for the quick change:

- Two presence changes (4.2) say it: `free` from `from` to `to` ("I have time until 14:00", said from
  now) and `busy` from `at` on ("busy", said now). They are kinds of their own, stored and pruned
  with the other changes, and they never change presence: visits, reminders and the presence shown
  stay as they were.
- A person's free time is the union of their `free` spans in the order they were said, each `busy`
  taking away everything from its moment on. A later `free` counts again.
- Free time marks only stretches the person is present for. It neither adds presence nor keeps it:
  a break (4.1b, 4.2), leaving or not coming cuts the stretch, and with it the free time, and
  returning before the free time ends finds it still there.
- The scheduler input splits each person's stretches where their free time begins and ends and
  sets `free` on the pieces inside it. The pieces touch, so the windows and the visits are the same.
- The web app has "I have time until…" and "Busy" next to "Break until…" and "Staying until…"; the
  bot has `/free 14:00` and `/busy`. A `/free` without a time offers one hour, two hours or another
  time. Neither shows whether you are free now.

Free hours in the weekly schedules (16 November 2026). On the first day in mode `on` the order with
the highest priority had only hassle plates, people were on shift all day, nobody said "I have time",
and those plates started only near closing, when the calm work had run out. Of 386 starts people
made by hand in the ten days before, 63 were hassle plates started while nobody had said so. The owner
decided that a weekly schedule names its free hours.

- A weekly schedule has free hours beside its breaks: spans that repeat every week, each with local
  hours within one day and the weekdays it falls on, such as 10:00 to 16:00 on weekdays. A person's
  week has its own, and so have the staffed hours of a location. They are a list of their own and not
  a mark on a stretch, so a shift from 08:00 to 20:00 stays one stretch.
- Free hours mark presence and never add it, like the quick change: a break inside them stays a
  break, and hours outside every stretch mark nothing. The free hours of the staffed hours mark the
  presence of "someone", so a hassle plate ranks as free-time work then (17.5) although nobody in
  particular is free.
- "I have time until 18:00" adds to the free hours. "Busy" ends the free time said before, as it
  did, and the rest of the weekly free hours it falls in; the next day's free hours hold again.
- The web app edits them under "Free hours", below the breaks, in a person's own week, in a week
  someone with `presence.manage` edits for them, and in the staffed hours of a location. The summary
  of a week names them after the breaks. The week tracks and the calendar do not draw them yet.

Example: Luna works 08:00 to 20:00 on weekdays with free hours from 10:00 to 16:00. At 11:00 Tiger is
cleared and gets feather clips x10, a hassle plate, before the wand handles of a higher priority. At
11:30 Luna says "busy": the next plate is handles again, until 10:00 the next morning.

{17.5} Ranking with hassle. While someone free is on site, a hassle plate whose parts are below their
stock target (17.2) ranks above order priority. Among plates of the same hassle, 6.2 decides as before.
While nobody on site is free, calm and normal plates rank first, by 6.2, and a hassle plate is a
candidate only when nothing else fits. An order whose deadline is at risk still goes first (6.7).

Example: the morning shift says "I have time until 12:00". Luna and Tiger get feather clips x10 for the
scratching posts (priority 2) although wand handles (priority 1) are short too. At 12:00 the shift is
busy again, and the next plates are handles.

{17.6} Use up the spool or leave a stub. When a plate needs more filament than the spool holds, the
farm either starts it and swaps the spool at the runout (the spool is used up) or changes the spool
first and keeps the rest as a stub. The choice is a setting with a limit: use up the spool unless the
pause until a swap would last longer than the limit. Both are set on the farm, a location and an
order, the narrowest winning. `runoutPolicy` (8.3) and the runout advice (spec 4.5.7 to 4.5.9) stay; the
plan decides how they meet the new setting.

Example: Socks has 12 g on its spool at 20:37, and the night plate needs 350 g. The spool runs out at
21:05, and nobody comes until 08:00. Eleven hours of pause is over a limit of 2 hours, so the advice is
to change the spool now and keep the 12 g as a stub.

The start dialog gives this advice for the start a person is about to make (main design 4.5.14): the
runout comes from the plate's recorded filament use as a period, and the advice weighs the start of
that period against the visit that would swap the spool. The scheduler's own plan still spreads a
plate's grams evenly over its print time.

{17.7} Print times from history. The slicer's estimate is wrong in a way that repeats for the same plate
on the same printer profile. In the replay, prints on one profile took about 14% less time than the
slicer said, so an evening print was planned to end at 21:28, after the last visit, and really ended
at 20:48.

Each plate version keeps two print times: the slicer's (`durationS`) and the real one (`historyS`).
A version is sliced for one printer profile, so its runs are all on that profile. The real time is
the median of the last five runs of the version that ended complete and skipped no object, each
counted by Moonraker's `print_duration`, which leaves pauses out. A failed or cancelled print, or
one that left objects out, did not print the whole plate and does not count. A version with no such
run has no real time and the slicer's is used. There is no correction factor and no ratio across a
profile: a version without its own prints gets nothing from another's.

The real time, falling back to the slicer's, is used wherever the farm predicts when a print ends:
the scheduler's `SchedulerPlate.historyS`, the time left of a print whose run is a known version
(main design {4.2.4}), the end of a start that is heating or waiting (M2b spec 11.1, item 2), the
visit forecast built from those ends, and the print dialog, which shows each plate's time, sorts
by it and fits it to the next visit. Screens show only the time the farm counts with, and an icon
beside it says where it comes from, with the explanation on hover or tap; the slicer's time is named
in that explanation.

Where the time comes from: a run that ends complete keeps the job's `print_duration`
(`print_runs.printed_s`), from the printer's state or, when the end was missed, from its job
history. Runs that ended before this was kept are read back once per printer from the printer's own
job history by job id, when the printer is first in sight after the upgrade; a printer that is away
is read when it comes back, and a job the printer no longer has leaves its run without a time. The
read only asks the printer and never writes to it.

{17.8} Schedules from history. For a person who has no weekly schedule, the farm proposes one from the
plates they cleared and the presence changes they announced in past weeks, day of the week by day of
the week. The person confirms it with one tap in a bot or the web app. Until then the scheduler leaves
it out (4.10).

{17.9} Lookahead over unequal spans. 6.6 adds the idle time of the likely follower to each candidate.
A candidate whose follower ends before the evening carries no night, while a candidate whose follower
is the night plate carries that night's idle time, although some plate after the first candidate will
idle through the same night. The shorter chain wins for that reason alone. Example: at 16:10 a wand
handle (2 h 40 min) followed by a night plate costs 4 h 10 min of idle; two feather clip plates
(1 h each) cost nothing, and the night after them is not counted. The comparison has to cover the
same span for every candidate; the plan chooses how, and the replay checks it.

{17.10} Balanced kits. The stock targets of 17.2 move complete kits forward for standing needs, so the
ranking key of 9.4 matters only for orders with a real quantity. The plan decides whether the engine
reads it there or the key goes.

A second replay on 12 November 2026, with the engine of section 17, showed the farm keeping kits level
inside a standing need whose targets were far off: feather clips of one kind were printed while the
other kind lagged. Targets alone do that only once a part reaches its target, so the engine reads the
key for standing needs too, counting the kits each part is short of its target (D13).

## 18. Visits have a price, and the farm plans as a whole

{18.1} What happened. On 16 November 2026 the farm ran in mode `on` for the first time. Seven printers
were ready at 10:56, with people at the location until 20:00, and one order led: 31 laser mice, which
every printer profile has as plates of one, two and three. The engine started plates of one on three
printers, plates of two on two and plates of three on two, with ends at 13:10, 16:09 and 17:50: three
walks to the printers before the evening where one would do. A replay of that moment showed two
causes.

- A visit cost nothing. With someone at the location all day, every plate was cleared within minutes
  of its end, so no plate idled and nothing counted against three separate visits.
- Each printer forecast alone. The lookahead of 6.6 and 17.9 plays a printer's chain against the
  demand left by the first plates of the printers that chose before it, and never against their
  later plates. Each of the seven counted "a plate of one now, a plate of three after it, another for
  the night" for itself: 49 mice planned against 31 needed. The short plate won on a future the farm
  could not print.

Played forward as one farm with one demand, every choice of plates gave the same 33 mice by the next
morning. The choices differed in visits: before the evening, three with the engine's plates and one
with plates of three everywhere.

{18.2} The price of a visit. `visitCostMin` says how many minutes of printer idle time one visit to
the printers is worth, 120 by default. It is a visit value like the minimum interval and the
tolerance: person scale, set on the farm and by each person, in force as 4.6 says, with the farm's
value for the staffed hours. At 0 visits are free, the costs are those of section 6 and the farm
plan (18.4) is left out. The default comes from the replay of 18.7: it is the lowest round value at
which the plates of 18.1 end together.

{18.3} A plate pays for the visits it adds. A visit is added when the location would not have it
without that plate's finish or spool swap; a plate that ends into a visit other printers need anyway
adds none. The cost of a candidate (6.1) is its idle time plus the price of the visits it adds, and
the same holds for the plate likely to follow and for the plates of 17.9, up to the common end. Each
visit takes the value in force when it is called.

Example: at 11:00 Luna is ready and Oscar prints until 17:50. Three laser mice are left. Three plates
of one end 13:15, 15:30 and 17:45 and wait 5 minutes in all; the plate of three ends 17:30 and waits
20 minutes for Oscar's visit. The plates of one idle 15 minutes less. With a visit worth 60 minutes
they add two visits, 120 minutes against 15, and Luna prints the plate of three. Since 18.10 the
plate of three wins even with free visits: the plates of one heat the bed three times, 20 minutes
more than the plate of three.

Visits decide between candidates of one priority, and when a reserved plate is weighed against a new
pick (3.5). A step down in priority still compares idle time alone (6.3), so a visit never makes
priority give way: wand handles that rank above the mice go first even when their plate needs a visit
of its own and the mice would need none.

{18.4} The farm plan. After every open printer has its pick (3.3), a farm step looks at the picks
together. A plan is one plate for each printer that starts. The step plays the farm forward under a
plan: the first run gives every printer its plate, and then each printer chooses again when it is
cleared, by the rule of section 6 without lookahead, all from one demand and into one set of visits.
A printer that waits to be cleared, cools or waits for a check chooses too, once the visit that takes
it is done (18.9). The step plays until the end of the span the printers' own picks compared their
chains over (17.9), and at least until the visit that clears the last first plate of any plan, at most
48 hours. A plan costs the price of every visit its plates add, for every plate started before that
end, plus the idle time of those plates up to the end.

- A printer can be moved to a plate that ranks level with its pick before cost: the same deadline
  and free-time standing, queue and order priority and balanced kits key, and past the same filters
  (blocks, hassle, spool timing), and that makes at least as many parts per hour as the pick (18.9).
  A printer whose pick came from a swap of 6.3 keeps it, and so does a plate frozen by a confirmation.
- The step tries moves from the printers' own picks: first every printer that can take a plate takes
  it at once, then single printers. It takes the move that lowers the cost most and repeats until
  none does, playing at most 48 plans in one run. Such a search can miss a better combination of
  plates.
- A reserved plate (3.5) is where the search starts for its printer, and a plan may take it away
  only by saving the printer's `reservationMinSavingMin`. A presence change at the location lifts
  that, as in 3.5.
- The step needs lookahead and a price on visits. The deadline forecast (6.8) and the plays of the
  step itself decide without it.

The decision of a moved printer carries the rule `farm_plan`, the plate its own rule picked, the
visits both plans add and what the plan saves (section 11).

Example: Luna, Mittens and Tiger are ready at 11:00, Oscar prints until 17:50, nine mice are left and
a visit is worth 45 minutes. Each printer alone picks a plate of one: it counts a plate of three
after it and three more mice for the night, seven in all, and three printers cannot have seven each
out of nine. Played as one farm, plates of one mean visits at 13:15 and 19:45 and no work for the
night; plates of three end 17:30, wait 20 minutes each for Oscar's visit and add no visit. The step
moves all three printers to the plate of three.

{18.5} The larger plate. Among candidates level in everything before it, the plate that gives the
orders more parts wins (6.2, key 6): one clear brings three mice instead of one. Before the visit
price this tie fell to the plate id. The largest plate is not always the pick: a plate of three that
would end after everyone has left still loses to a plate of two that ends before, with a long plate
for the night after it, because it idles less.

{18.6} What the step does not do. It never moves a printer across priority. It never holds a printer
back or delays a start to line ends up: a printer with work starts. It does not change how visits are
made (4.3 to 4.6): the idle allowance stays 0 and a lone finish still gets its visit. The balanced
kits key (9.4) ranks before cost, so where it separates two plates the price of a visit has no say;
on 16 November that was the case for the short hassle plates of the evening, once the calm work had
run out.

{18.7} The replay. The moment of 18.1 was played forward to the next morning with the engine before
and after, on a copy of the farm's database.

| A visit is worth | Visits that day |
|---|---|
| nothing (the engine before) | 13:19, 16:08, 18:34, 19:57 |
| 30 or 60 minutes | 15:35, 17:58, 19:36 |
| 90 minutes or more | 17:49, 18:38, 19:53 |

Every row prints the same 33 mice. At 60 minutes the three printers with the shortest plates still
take a plate of two and then a plate of one: a visit at 15:35 that saves them about 100 minutes of
waiting for the others. From 90 minutes on, every printer takes the plate of three and the visit at
17:49 clears seven printers. The visits after 18:00 come from short hassle plates in every row
(18.6). A replay of the 391 starts
people made by hand from 6 to 16 November changed in four places, the four starts of 18.1 themselves.

{18.8} Free hours. The same day the owner decided that hassle plates should start by themselves in
hours marked free in a weekly schedule, the part of 17.4 left for later. It is built separately.

{18.9} What 17 November showed. At 08:23 every printer had finished in the night. A person had just
cleared the first one and was walking along the rest; one printer had paused for a spool since 03:05
with about an hour and a half left. Two printers each picked a plate of five parts of 50 minutes. The
farm plan step moved both to a plate of one part each of two kinds, 16 minutes, while the order still
lacked 70 of one part and 49 of the other: a pre-heat, a clear and a trip for two parts. A replay of
that moment on a copy of the farm's database gave the same moves, and showed three faults.

- The plan's cost had no parts in it. A short plate that ended into a visit other printers needed
  cost nothing, a long plate that needed its own visit cost 120 minutes, and the parts each made did
  not count.
- The engine read the last clear as a finished visit. The six printers still waiting for that walk
  waited, in the plan, for the minimum interval, 30 minutes later. The short plate ended into that
  imagined visit and so added none.
- The plays left out every printer that waited for a person. They never printed again in any plan,
  so the plates they started right after the walk, which ended with the long plates, were missing,
  and so were the visits the long plates would have shared with them. The plan was compared over
  an hour only, up to the visit of the long plate.

The engine now does three things.

- The farm plan step offers a printer only the level plates that make at least as many parts per
  hour as its own pick: the parts the plate yields over pre-heat, print, start mesh, cooling and the
  longest clear. Idle time, visits and the demand left stay out of that number, so a short plate to
  fill the time before people leave is still the job of the printer's own pick (18.5), never of this
  step.
- A walk is under way while the last visit cleared something less than the longest action of a visit
  ago (a spool change, 5 minutes by default) and printers wait for a person now. They are on that
  walk: the interval since the last visit holds none of them back, and the first planned visit is
  now.
- The farm plan plays the printers that wait to be cleared, cool or wait for a check: they choose
  like the others once the visit that takes them is done. Plans are compared over the printers' own
  span (17.9), and every printer that starts gets the plate of the plan that was played, also one the
  step did not move.

Played again with these changes, the two printers keep the plate of five. The decisions the farm
logged on 16 and 17 November were replayed with the engine before and after: 6 of 155 changed, the
two moves of 17 November among them, and one move of 16 November from a plate of three to a plate of
two that the step no longer makes.

A printer's own pick could still take the short plate when the price of a visit outweighs the idle
time it saves: its lookahead does not know the plates the printers on the walk will start. In the
replay of the two days one own pick, in shadow mode, took a plate with fewer parts per hour than a
level one. Section 18.10 is what happened next.

{18.10} Parts in the cost. Three minutes after 18.9 went live on 17 November, at 10:00, a person
cleared every printer and switched the scheduler on. Oscar was about to finish a plate of three
scratching posts that had paused for a spool in the night. Luna and Mittens, the two printers that
had both a plate of one feather clip and one wand handle (16 minutes) and a plate of five clips (50
minutes), each picked the clip and handle again. This time the farm plan step had nothing to do with
it: the printers' own picks chose it.

A replay of that moment on a copy of the farm's database reproduces every logged pick when Oscar ends
between 10:05 and 10:15. The printer's own estimate, which the farm used, is not kept; the history
alone puts the end at 10:23, after the replay tool learned to add the time a print spent paused to
the end of a print that resumed. Luna's two chains over its span to 20:20:

| First plate | Then | Idle | Visits added |
|---|---|---|---|
| clip and handle, ends 10:29 into Oscar's visit | five clips, then wand rods | 16 min | 3 |
| five clips, ends 11:03, waits 14 min for the others | wand rods | 19 min | 3 |

Both chains add the same visits, so idle time decided, and the clip and handle won by 3 minutes. The
cost did not see what the short plate spends to make its two parts: a pre-heat of 10 minutes and a
start mesh of 3, for two parts instead of five. Parts per hour (18.9) counts exactly that, and the
farm plan step was guarded by it, but the printer's own pick was not.

The cost now counts it. Every plate a candidate's chain plays (6.1, 17.9) adds its pre-heat, start
mesh and cooling, the part of each before the end of the span, as idle time is counted. Options of
one priority compare idle time, this time and the price of visits; a step down in priority still
weighs idle time alone (6.3). The farm plan step (18.4) adds the same time for every plate it plays
before the end of its span. In the replay of 10:00 Luna's clip and handle now costs 13 minutes more
than the plate of five, and the explanation says so:

```text
passed over Feather clip x1, wand handle x1 (wide bed) (Cat wand toys, priority 1.1): it would idle 2 min less but spend 13 min more on pre-heat, start mesh and cooling
```

Every plate of the same priority that a decision passed over now gets a line with its reason: the
balanced kits key, the cost and what makes it up (idle time, pre-heat, visits), or the tie-break
that settled a cost level to the minute. Before, such a plate showed only when it idled less and
added visits, so a log could not say why a printer took the plate it took.

Luna takes the five clips and Mittens ten wand handles, the plate with the most parts per hour on its
bed once Luna has the clips. The other five printers keep their plates. This is no second guard on
the printer's pick: a short plate still wins where it saves more idle time than its pre-heat costs,
such as a plate that ends before people leave with a long plate for the night after it (18.5).

The guard of 18.9 on the farm plan step stays: with this cost it rarely has anything to remove, and
it keeps the step from trading parts for a visit where the visit's price is larger than any pre-heat.

The owner also asked why Daisy, a printer with the closed bed, took ten wand handles that end at
11:17, 11 minutes after the plates of five clips on the small beds, and so a later visit. The
balanced kits key decided, not the cost. Daisy chooses after Abby, Bella and Coco, which have just
taken fifteen clips, so more kits lack a handle (37) than a clip (33), and the key ranks before cost
(6.2, 18.6). Both plates cost the same give or take a minute, with the same visits. Its explanation
now says so:

```text
passed over Feather clip x5 (closed bed) (Cat wand toys, priority 1.1): balanced kits rank first: its parts are 33 kits short, the chosen plate's 37
```

With this change the ends of the seven plates started at 10:00 fall between 11:03 and 11:17 and the
clears between 11:08 and 11:24, in two visits; before, the two short plates ended at 10:29 and the
clears ran from 10:33 to 11:22, in three.

What it does not cover. The price of a visit is 120 minutes and a pre-heat 10 to 15, so a chain that
adds one visit fewer still beats one that makes more parts. Where a long plate's chain ends in a
visit of its own inside the span and the short plate's chain ends just after it, the long plate pays
for that visit and the short one does not. The replay of 16 and 17 November met this once, in shadow
mode (below); a copy of the 10:00 farm with other end times for Oscar meets it more often.

The decisions the farm logged on 16 and 17 November (170, in modes `on` and `shadow`) were decided
again with the engine before and after. Nine changed. Picks with fewer parts per hour than a plate
level with them went from five to two:

- 16 November, 08:38, shadow: a scratching post plate of one over a plate of three. The plate of three
  would idle 7 minutes less but adds one more visit over the span, worth 120 minutes. Before this
  change the decision logged half a second earlier made the same pick.
- 16 November, 10:56: a plate of two scratching posts over a plate of three. Two plates of two end
  at 15:26 and 19:57, before people leave at 20:00. A plate of three ends at 17:15 and needs a plate
  of one after it to fill the day, one pre-heat more for the same four posts.

The fixture `fixtures/wand-morning.ts` is the farm of 08:23 and 10:00 in cats: the farm's numbers
with the names, ids and time zone changed.
