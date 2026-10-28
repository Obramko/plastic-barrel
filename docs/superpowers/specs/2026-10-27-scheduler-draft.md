# plastic-barrel: scheduler draft

Research draft, 27 October 2026. Accepted on 28 October 2026: the design is now the scheduler design
(`2026-10-28-scheduler-design.md`), which wins where the two differ. This draft keeps the reasoning, the
questions and the owner's answers behind it.

This draft works out how the M3 scheduler (spec 4.3, 4.4, 4.5.7, 11.4) could decide what each printer
prints and when. It comes with a prototype in `packages/scheduler` and a simulation in
`tools/scheduler-sim`. Both are a reference only and live on the branch
`claude/scheduler-prototype-settled`, not on `main`; the file paths and test names below refer to that
branch. Statements are numbered like the spec, so replies can go by number ("7.3 no",
"SQ4 location value"). The questions are SQ1 to SQ30 in section 13; the owner's answers are in section
14. Sections 4a (several operators and changes during the day) and 4b (print blocks) were added on 27
October.

## 1. The problem

{1.1} A printer that has finished stands idle until someone clears its plate. Operators do other work and
come in rounds, so a print that ends just after they leave waits for the next round, which at night
means the next morning.

{1.2} Today the owner and the operators plan around this by hand: identical parts so that printers
finish together, long prints to cover the night. The scheduler takes over that planning.

{1.3} Each time a printer is cleared, the scheduler picks the next plate for it. The pick weighs three
things against each other: the priority of the work, the idle time the plate leads to, and whether
the farm has power to heat the bed now.

{1.4} The scheduler only plans. Safety stays where the spec puts it: nothing starts without a cleared
plate (spec 4.1.3), the power budget enforces its own limit at run time (spec 4.4.2), and guards can
veto any start (spec 4.2.14).

## 2. Inputs and outputs

{2.1} Inputs, read fresh at every decision:

| Input | Where it comes from | Used for |
|---|---|---|
| Printers: state, mode, tags, queues served, loaded spool, power source and start cost, pre-heat time | adapter, printer settings, Spoolman | who can print what, and when |
| Busy printers: predicted end and the parts on the plate | ETA (spec 4.2.4) | same-part rounds, the round forecast |
| Plates: required tags, material, colour, duration, filament, parts yielded | slicer metadata (spec 4.6.3) | candidates and their cost |
| Queues and orders: priority, deadline, remaining parts of the open batch | orders, batches, stock (spec 3.9, 3.10, 4.3.13) | priority, demand |
| Presence: when each operator is at the farm | weekly schedules, date exceptions, overrides (spec 4.3.11) | rounds, and who each round belongs to |
| Round settings: minimum interval, tolerance, clearing duration per printer | each person's settings, inherited from the farm (spec 4.3.4, ADR 0013) | rounds |
| Power sources: capacity, and power already held | power budget (spec 4.4) | pre-heat slots |
| Print blocks: windows with a note and a policy | farm, location, place and printer settings, and blocks people set | what may start, and when (4b) |
| Swap threshold N and the swap strategy per printer group | printer group settings (spec 4.3.3) | the idle-versus-priority rule |

{2.2} Outputs, one per ready printer:

- `start`: the plate and the order it serves, when to start pre-heat, when to send the print, the
  expected end, the round that clears it, the expected idle time, the plate likely to follow it, and
  the reasons (section 10);
- `wait`: a reason, such as "no plate matches its tags, loaded filament and queues".

{2.3} A second output, not in the prototype yet: the round forecast. It groups the predicted finishes of
all printers into rounds ("round at 22:00: Luna, Mittens, Socks, Tiger"), which feeds the bots
(spec 4.3.12) and the overview.

## 3. The decision loop

{3.1} The loop runs on events, not on a clock: a plate cleared, a print ended, an external print adopted,
presence changed ("leaving now"), an order or a priority changed, a spool replaced, a power capacity
changed, a power slot freed, a print block set, lifted, beginning or ending. A slow tick (every five
minutes) catches ETA drift.

{3.2} Each run decides only for printers that are ready: in auto, idle and cleared (spec 4.1.3). For
busy printers it forecasts, and the forecast is never a commitment. The plate likely to follow on each
busy printer is shown in the overview and in the round announcements, marked as likely, and is never
locked (SQ17).

{3.3} Printers choose one after another. The printer with the fewest candidate plates goes first, so a
printer that can print anything does not take the only work a small printer could do. Each choice
uses up demand and a power slot before the next printer chooses.

{3.4} For each printer the step:

1. lists the candidates: plates of orders with remaining demand, from queues the printer serves, that
   match its tags and loaded filament (spec 4.3.1);
2. finds the earliest power slot for its pre-heat (section 6);
3. plays every candidate forward: pre-heat, print, a spool swap if the spool runs out, the round that
   clears it, then the plate likely to follow (section 5);
4. ranks the candidates and applies the idle-versus-priority rule (section 5);
5. records the choice with its reasons.

{3.5} A start decision with a pre-heat time in the future reserves the printer. Later runs may change
the plate until pre-heat starts, but only when the new choice saves at least the minimum saving to
replace a reservation (default 15 minutes, set on the same levels as N). A deadline or a presence
change as the reason bypasses that limit (SQ19). Once the bed heats, the choice holds, and only a
person can switch or cancel it (spec 4.2.11). This keeps a drifting ETA from flipping a printer between
plates every few minutes. Example: Tiger holds a reservation for a post base. After an unrelated event
a replan finds wand handles that save 8 minutes of idle time. With the default of 15 minutes the
reservation stays; with the setting at 0 it switches. If the replan came from "I'll stay until 23:45",
the limit does not apply.

{3.6} Pre-heat is part of the start decision. The scheduler never pre-heats a printer before its plate
is cleared: the bed may hold a finished print, and anti-goal 2.3.3 forbids starting anything then.

{3.7} The selection sits behind one function, `decide(farm, options) → decisions` (spec 4.3.9). Ranking
plugins (spec 4.5.9) would tap a waterfall hook between steps 3 and 4.

## 4. Rounds and operator availability

{4.1} Presence is a list of stretches when someone is at the farm. The weekly schedule and date exceptions
produce them; overrides edit them:

| Override | Effect on presence |
|---|---|
| "leaving now" | the current stretch ends now |
| "staying until 01:00" | the current stretch ends at 01:00 |
| "nobody tomorrow" | tomorrow has no stretches |
| "tomorrow I'll be here 10 to 20" | tomorrow is one stretch, 10:00 to 20:00 |
| "I'll drop by at 20:00 and 22:00" | two short stretches, 20 minutes each unless the person says otherwise |

{4.2} Rounds come from presence. The first round of a stretch is at its start and the last at its end
(the anchors of spec 4.3.4); between them, rounds are no closer than the minimum interval. A stretch
shorter than the interval is one round that lasts the whole stretch: someone there from 22:00 to 23:00
clears whatever ends in that hour.

{4.3} A print is cleared at the first round it can reach. A round at time R waits up to the tolerance
for a print that ends just after it, but never past the end of its stretch: with closing at 23:00, a
print ending at 23:15 waits for the morning even with a 20-minute tolerance.

{4.4} The scheduler forms rounds from predicted finishes, the way `nextVisits` in
`packages/core/src/visit.ts` groups ready printers by tolerance, and never from a fixed grid: a print
that is done is cleared at the next round, so rounds follow the finishes (SQ12). It builds at least 48
hours of rounds ahead from the weekly schedule (SQ6). The prototype does both, with the
simplifications listed in 12.2.

{4.5} Rounds and the next visit (spec 2.1.8) answer different questions. Rounds are the scheduler's
forecast of when plates get cleared, built from presence and the round settings. The next visit tells
one person when they can go and when they should go, with their own tolerance, interval and idle
allowance (ADR 0011). The scheduler plans each round with the tolerance and minimum interval of the
people on shift. A person who sets no values of their own inherits the farm's through the settings
cascade (ADR 0013, SQ4). An operator who says "call me at most once an hour" changes what the farm
prints while they are on shift.

Example: the day shift of 4a.3 works 13:00 to 21:30. The farm's minimum interval is 90 minutes. If the
day-shift operator sets nothing, the rounds from 14:00, when the morning shift has left, fall at 14:00,
15:30, 17:00, 18:30, 20:00 and 21:30. If they set 60 minutes, the rounds fall every hour from 14:00 to
21:00, and the last one at 21:30.

When two people are on site, the round follows the smallest minimum interval among those present, so
the person who comes more often wins. The tolerance comes from the person the round belongs to. Outside
an overlap each round uses the values of whoever is there. The rounds builder takes the values per
person (SQ4a).

{4.6} The clearing duration per printer (spec 12.4l) is the time a person needs to clear one printer.
Each person has a range, a shortest and a longest time, about 15 seconds to 1.5 minutes by default; it
is a global setting that a person can override. The duration makes the last printer of a big round
start later than the first, and the two ends serve different questions. Start planning adds the
longest time times the printer's place in the walk order to its clear time, so it never promises a
start too early; a faster person simply starts earlier and the next run plans again. The next visit
uses the shortest time and moves the time to go earlier by it for every printer already ready, so the
last print finishes while the person clears the others (spec 2.1.8). The farm UI shows the walk order
(SQ9).

## 4a. Several operators and changes during the day

{4a.1} Assumptions. Presence belongs to a person at a location. Everyone who has presence at a location
holds the permission to clear plates there and can clear every printer of that location; the server
builds presence only from such people. An operator cannot cover only some places in M3 (SQ13); a later
update may spread the places of a location over several rooms.

{4a.2} Rounds come from the union of everyone's presence. Overlapping or touching stretches merge
first, and the rules of 4.2 apply to the merged stretch, so two people on site at 14:00 make one round.
Each round lists the operators present when it begins. That list says whom the round belongs to and who
gets its reminder. Everyone present gets it in their private chat, and the farm's group chat gets it
once. The reminder has an "I'm going" button: pressing it edits the reminder in everyone else's chat to
say that person is on the way. If no plate is cleared within a set time after the press, the reminder
goes out again to everyone. The first plate cleared ends the reminder for the rest (SQ14, spec 12.4h).
An overlap follows the smallest interval of the people present (4.5, SQ4a).

{4a.3} Example: the morning shift works 08:00 to 14:00, the day shift 13:00 to 21:30, and an evening
drop-in comes at 20:00 and 22:00 for 20 minutes each. Minimum interval 90 minutes, tolerance 20.

| Rounds | Belong to |
|---|---|
| 08:00, 09:30, 11:00, 12:30 | Morning shift |
| 14:00 | Morning shift, Day shift |
| 15:30, 17:00, 18:30 | Day shift |
| 20:00 | Day shift, Evening drop-in |
| 21:30 | Day shift |
| 22:00 | Evening drop-in |

Planned one person at a time, the three would make 13 rounds; merged they make 11. The 22:00 visit
comes 30 minutes after the 21:30 round. Someone announced it, so it is a real trip, and the minimum
interval applies only inside a merged stretch (SQ15).

{4a.4} Each announced change edits the presence of the person who announced it:

| Said | Change | Effect on presence |
|---|---|---|
| "Today I'll stay until 23:00" | `stay_until` 23:00 | the stretch they are in now ends at 23:00; said while away, a new stretch starts now |
| "I'm leaving at 18:00 instead of 20:00" | `leave_at` 18:00 | the stretch that contains 18:00 ends then; at the current time it means "leaving now" |
| "I won't come tomorrow morning" | `not_coming` 00:00 to 12:00 | that span is cut out of their stretches, splitting one if needed |
| "Tomorrow I'll be here 10 to 20" | `coming` 10:00 to 20:00 | a new stretch |

Everyone changes their own presence. A separate permission, held only by admins by default, lets a
person change anyone's. "Nobody tomorrow" for a whole location is the same `not_coming` for everyone
and needs that permission (SQ18).

{4a.5} A change is an event (3.1). The rounds are rebuilt and the loop runs at once. Ready printers and
reservations whose pre-heat has not begun are decided again; a reservation first gives its parts back to
demand, so it competes on equal terms with everything else. It is replaced only when the new choice
saves the minimum saving of 3.5, unless the presence change itself is the reason (SQ19). A printer whose
bed already heats keeps its plate (3.5). A decision that changes a reservation records the plate it
replaced and the change that caused it, and the explanation says so.

{4a.6} Worked example. Tiger, a large printer, is cleared at 20:00. Someone printing by hand holds the
whole inverter until 20:10, so Tiger's pre-heat is reserved for 20:10. The plates and queues are those
of section 9; tomorrow the morning shift works 08:00 to 14:00 and the day shift 13:00 to 21:00.

| Day shift tonight | Tiger reserves at 20:00 | Said at 20:05 | Tiger at 20:05 |
|---|---|---|---|
| until 21:00 | post base, ends 06:20, cleared 08:00, cost 1 h 40 min | "I'll stay until 23:45" | wand handles, end 23:35, cleared 23:45, cost 10 min |
| until 23:00 | mouse shells, end 21:50, cleared 23:00, then a post base | "I'm leaving at 21:00" | post base, because the shells would now wait until 08:00 |

The first change, as the explanation reads:

```text
Tiger: Wand handles x4 (Cat wands, priority 1.1), pre-heat at 20:10
changed from Scratching post base after a presence change: Day shift stays until 23:45
```

{4a.7} The same changes in other situations:

- With only wand handles to print and no wait for power, staying until 23:45 turns 8 h 35 min of idle
  time into 20 minutes: the handles end at 23:25 and are cleared at 23:45 instead of 08:00.
- When the morning shift cancels tomorrow morning, the first round after the night moves from 08:00
  (morning shift) to 13:00 (day shift). A post base that ends at 06:10 then idles 6 h 50 min instead of
  1 h 50 min.
- A change that moves no choice, such as staying until 21:10, keeps the reservation, and the explanation
  does not mention it.
- A printer that began heating at 20:00 keeps its mouse shells through "leaving at 21:00"; a second
  printer whose pre-heat was still ahead switches to a post base.

{4a.8} Every case in 4a.3 to 4a.7 is a test in `packages/scheduler/src/presence.test.ts`.

## 4b. Print blocks

{4b.1} A print block is a window in which no new print starts. It is set on the farm, a location, a
place or one printer, and a printer is covered by every block on its chain: the farm's, its
location's, its place's and its own. A window is one-off (a start and an end; no start means "from
now", no end means "until someone lifts it") or weekly, as stretches of local time in the
location's time zone (spec 5.1.7). A weekly stretch whose end is at or before its start runs past
midnight. Every block has a free-text note that people see, such as "neighbours sleep", "planned
power cut" or "moving Tiger". The scheduler never reads the note.

Creating, changing and lifting any block, weekly ones included, needs a permission of its own, which
only admins hold by default. A block has no maximum length, because a limit could be dodged by lifting
the block and setting it again. No built-in manager role is added for now. Setting, changing and
lifting a block notifies nobody by default. Whoever creates, changes or lifts a block chooses whom to
notify: nobody, the people on shift during the window, everyone who works at that location, the admins
only, or people picked by hand, and separately whether to post it in the farm's group chat. The message
names who did it and the note. The clearing hold (4b.10) offers the same choice (SQ21).

{4b.2} Inside a window no new print starts. That is what a block is, and no setting turns it off.
Everything else is the block's policy, set with a few fields when it is created:

| Field | Meaning | 0 or no means |
|---|---|---|
| `overrunMin` | a print may still run this many minutes after the window begins; the scheduler starts no plate expected to end later than that | prints must end before the window |
| `preheatBeforeEndMin` | pre-heat may begin this many minutes before the window ends, so the print begins as it ends | no pre-heat inside the window |
| `autoStartAfter` | when the window ends, the scheduler starts prints by itself | the first start waits for a start confirmation |

A start confirmation is an explicit action that releases a reserved print: a button in the UI or the
bots, or a G-code file or macro on the printer. A round never starts a print. A reservation that does
not start by itself waits for the confirmation, whenever it comes (SQ29).

{4b.3} The scheduler, for every printer:

- starts nothing inside a window, and stops a pre-heat that has not sent its print yet when a
  window comes into force, unless the window allows pre-heat at that moment;
- before a window, starts only plates expected to end a margin before the window's start plus its
  overrun, so a shorter plate fills the time and a long one waits; the margin is 5% of the plate's
  duration and at least 10 minutes, and is a farm setting (SQ26);
- when nothing fits, reserves a plate for after the window, by its policy: pre-heating in its last
  minutes and starting at its end, or waiting for a start confirmation; a window without an end
  reserves nothing, and the printer waits with the block as its reason;
- never stops a running print;
- counts no blocked time as idle cost, because nobody could have used it.

When a block is created, the scheduler warns at once which running prints will not finish before the
window's start plus its overrun, and offers choices: drop some parts of the plate, or speed the print up
(a print speed control is in the backlog). When the expected end of a print later moves past that point,
the dashboard shows a large red warning. These are hints for the operator (SQ25). A window that begins
soon is announced on the dashboard only, for example "the cut starts in 30 minutes, nothing new will
start"; it sends no notification (SQ30).

Lifting a block, and the end of a window, are events (3.1): the loop runs again at once.

{4b.4} Windows that overlap or touch on one printer's chain merge into one stretch, and the stretch
takes the strictest policy of its windows, field by field: the smallest overrun, the smallest pre-heat,
and a start by itself only when every window allows it. A narrower level cannot loosen a broader
one. A printer that should print while the room may not, such as one in a closed cabinet, gets this
by setting the block on the place where the rest stand instead of on the farm (SQ28).

{4b.5} The examples of the earlier drafts are policies of this one model:

| Example | Window | Overrun | Pre-heat before end | Starts by itself after |
|---|---|---|---|---|
| Night at home, "neighbours sleep" | weekly, 22:00 to 07:00 | 0 | 10 or 20 min | yes |
| Planned power cut, batteries for 30 minutes | once, 14:00 to 16:00 | 30 min | 0 | no |
| Moving one printer, "moving Tiger" | once, from 14:00 until lifted | 0 | 0 | no |
| Power gone now, "power outage" | once, from now until lifted | 0 | 0 | lifted by hand |

"No" means the start waits for a start confirmation (4b.2).

{4b.6} Night at home. At 20:00, with the block from 22:00, Tiger gets laser mouse shells that end at
21:40. The post base (06:10) and the wand handles (23:25) are left out:

```text
Tiger: Laser mouse shells (mice, priority 1.3), pre-heat at 20:00
left out for print block 22:00 to 07:00 (neighbours sleep): Scratching post base would end 06:10; Wand handles would end 23:25
```

The shells are cleared at 07:00. They stood 9 h 20 min, of which 9 h fell in the block, so they
cost 20 minutes of idle time. At 21:00 nothing ends before 22:00, so Tiger gets the post base reserved
for 07:00, and it starts by itself. Eight printers cleared overnight on an inverter for four, with
ten-minute pre-heats:

| Pre-heat before end | Beds heat | Prints begin |
|---|---|---|
| 0 | four at 07:00, four at 07:10 | four at 07:10, four at 07:20 |
| 10 min | four at 06:50, four at 07:00 | four at 07:00, four at 07:10 |
| 20 min | four at 06:40, four at 06:50 | all eight at 07:00 |

The power hold covers only the heat-up, so with 20 minutes the first four beds wait warm while the
next four heat. A pre-heat begun at 06:45 under the 10-minute policy is stopped and moved to 06:50;
one begun at 06:50 stays.

{4b.7} Planned power cut with batteries for 30 minutes. The cut is from 14:00 to 16:00. At 10:00, with
the margin set to 0, a plate of 4 h 20 min, ending 14:30, may start; one of 4 h 21 min, ending 14:31,
may not, and is reserved for after the cut. With the default margin of 5% and at least 10 minutes, the
4 h 20 min plate needs 13 minutes and must end by 14:17, so a plate of 4 h 10 min, ending 14:10, may
start and one of 4 h 20 min, ending 14:20, may not. Because the cut does not start prints by itself,
the reservation waits for a start confirmation. Until someone gives it, the printer stands from 16:00
and the wait counts as idle time; with "starts by itself" it would start at 16:00. If the power goes
without warning, someone sets an open block "power outage" on the farm: a bed that is pre-heating
stops, running prints go on (they draw what they draw; the scheduler cannot help that), and when the
power is back someone lifts the block and the loop plans again.

{4b.8} Moving one printer. On Thursday at 10:00 someone sets a block on Tiger from 14:00 until lifted,
"moving Tiger". Tiger gets wand handles that end at 13:25; the post base, which would print until
20:10, is left out. On the left rack instead of Tiger alone, the block covers Tiger and Luna, while
Smokey in the cabinet still gets the post base.

```text
left out for print block from 14:00 until lifted (moving Tiger): Scratching post base would end 20:10
```

{4b.9} Overlap. Every day from 22:00 to 07:00 (no overrun, 20 minutes of pre-heat, starts by itself),
and on Friday a planned cut from 06:00 to 08:00 (30 minutes of overrun, no pre-heat, waits for
someone). On Friday morning they make one stretch from 22:00 to 08:00 with no overrun, no pre-heat and
no start by itself. A printer cleared at 23:00 gets a plate reserved for after 08:00, and the
reservation waits for a start confirmation.

{4b.10} The clearing hold (spec 12.4b here, 4.2.15 on its own branch) is a different thing. It keeps
finished prints on the beds while visitors are shown around: "plate cleared" is refused and nobody is
called. A print block keeps clearing working and only stops new prints. Both leave running prints
alone, and a farm may have both at once.

{4b.11} Printer modes (spec 4.1.2) already keep the scheduler away in two ways. `manual` is a person's
direct switch: the printer works normally and the queue leaves it alone, with no reason and no time.
`out_of_service` means broken or under maintenance, and leaving it sets the needs-check latch (spec
4.1.4). A block on one printer complements both: it carries a note and times, can be planned ahead,
works at any level, and sets no latch when it ends, because nothing about the printer changed. So
`manual` stays the person's direct control, and a block is for when the reason and the timing matter
(SQ22). A printer that gets taken apart still goes `out_of_service`.

{4b.12} Rounds and visits. Blocks change no presence, so rounds stay as they are. They change what a
visit is worth, and the next-visit planner (spec 2.1.8) judges it with the general idle rule (SQ27).
For a printer that cannot start until a block ends at T, the planner predicts the idle time after T if
nobody can clear the printer then. If that idle is above the allowed amount, the printer is cleared
before the block, so that it starts by itself after it. Otherwise nobody is called early: a printer that
may not start before 07:00 gains nothing from being cleared at 23:00.

Whether a finished print on a blocked printer counts toward calling people is a farm setting, no by
default; until the block ends the visit lists such printers as "blocked", and after that they are
ordinary ready printers (SQ23). Example: Luna finishes a print at 22:30
inside a block from 22:00 to 07:00, and nobody is there before 07:00. With no, Luna does not count and
the visit lists it as blocked. With yes, Luna counts as ready from 22:30 and the planner may call
someone for it under the idle rule. From 07:00 Luna is an ordinary ready printer either way. A printer that waits for a start confirmation counts in the
next-visit rule like any other ready printer: its idle time follows the idle allowance and the
tolerance, and a person is called as usual. It adds no field to the policy (SQ30).

{4b.13} Tests in `packages/scheduler/src/blocks.test.ts` cover a block in force at each level, a block
elsewhere, lifting, a stopped pre-heat next to a running print, a block ahead that lets only short
plates start, a block on a place, the overrun boundary (14:30 yes, 14:31 no), a block ahead without an
end, start by itself on and off, the pre-heat boundary and the staggered morning, the overlap merge,
idle time without blocked time, a morning reservation, daylight saving and the week boundary.

## 5. Idle versus priority

{5.1} The cost of a candidate is the idle time it leads to:

- the wait from the end of the print until the round that clears it;
- plus, when the spool runs out mid-print, the wait from the runout until the round that swaps it
  (the sensor pauses the print, spec 4.5.7);
- plus the idle time of the plate likely to follow (the lookahead, 5.6).

Waiting for a power slot is not part of the cost: every candidate on that printer waits the same.

{5.2} Ranking, highest first:

1. an order whose forecast misses its deadline (spec 4.3.3);
2. queue priority, then order priority (1 is highest);
3. cost;
4. a part that another printer finishes in the same round (spec 4.3.16);
5. the smallest surplus over the remaining demand (spec 4.3.6);
6. the plate id, so the result is stable.

{5.3} The rule. Start from the top-ranked candidate and walk down the list. A candidate replaces the
current pick when it saves at least N of idle time against it (N per printer group, default 2 hours,
spec 4.3.3). Each step down in priority has to pay for itself: with handles idling 8 hours, mice idling
5 and a post base idling 0, the pick moves from handles to mice (3 hours saved) and on to the post base
(5 more). Within one priority the cheaper candidate already ranks first.

Idle time is measured at the round that clears the print, not at the print's end (SQ1). A
lower-priority plate may go first for free when the higher-priority parts still reach the same round:
N applies only when they would reach a later round. Section 9.4 shows it.

How the walk goes is a setting of the printer group, next to N (SQ2):

- step by step (default): the walk above, where each step pays N on its own against the current pick.
- cheapest saving: take the cheapest candidate that saves at least N against the top-ranked one, and
  skip the steps between.

Example with N = 2 hours:

```text
                       idle after the print
Wand handles   (1.1)   ########   8 h   top-ranked
Laser mice     (2.1)   ######     6 h   saves 2 h against handles
Post base      (2.2)   #####      5 h   saves 3 h against handles, 1 h against mice

step by step     handles -> mice (saves 2 h) -> stop, post base saves only 1 h more   prints mice
cheapest saving  against handles: mice saves 2 h, post base 3 h; post base is cheaper  prints post base
```

Step by step keeps priority stronger and each skip explains itself in one line; cheapest saving goes
for the largest gain once any gain clears N.

{5.4} Nothing replaces an order whose deadline is at risk, except another order at risk (SQ3).

{5.5} N set to infinity turns the rule off and leaves pure priority; N set to 0 makes the scheduler
minimise idle time and use priority only to break ties. The simulation compares both ends.

{5.6} One-step lookahead (spec 4.3.5). For each candidate the scheduler asks what the printer would most
likely print after the round that clears it, using the same rule without further lookahead and without
power contention, and adds that plate's idle time to the cost. The lookahead earns its keep in two
cases, both pinned by tests:

- A short plate that ends before the last round lets a long plate start before closing; a slightly
  longer plate that ends with nobody waiting does not. Alone, the second looks better (no wait);
  with the lookahead the first wins, because the ten-hour plate after it covers the night.
- A swap that looks like a big saving can turn out small once the next plate is counted. Section 9
  shows this on the small printers, where the saving is 1 h 40 min and not 8 h 15 min.

{5.7} Plates after the follow-up are not considered. One step is what the spec asks for, it keeps the
explanations short, and the follow-up is only a forecast.

{5.8} The deadline forecast in the prototype is crude: the order's remaining print time divided by the
printers that serve its queue and fit its plates. The simulation shows why that is not enough
(section 12.4). The scheduler plays the queue forward with the same rule and the known rounds, which
takes milliseconds at farm scale, and flags an order when its last part lands after the deadline. It
warns the owner ahead by the deadline warning lead time, a farm setting with an override per order
(SQ8).

## 6. Power budget and staggered starts

{6.1} A printer holds its start cost from the start of pre-heat until its bed stops drawing full power
(spec 4.4.1). For planning, the prototype uses the printer's pre-heat time as the length of the hold.

{6.2} The earliest slot is the first moment at or after now when the printer's cost fits under the
source's capacity for the whole pre-heat, counting holds of printers heating outside the scheduler
(spec 4.4.3) and the slots handed out earlier in the same step.

{6.3} A staggered start moves the print's end, and with it the round and the idle time. The scheduler
plays every candidate forward from the printer's slot, not from now (spec 4.3.12). In the worked
example the four big printers pre-heat ten minutes after the small ones, which is why their plates end
at 21:50 and not 21:40.

{6.4} Slots in a plan are a forecast. The power budget still enforces the limit when it is time to heat
(spec 4.4.2): if a manual print took the slot meanwhile, the printer waits and the next run of the loop
replans.

## 7. Spools

{7.1} A candidate must match the loaded filament (material and colour). A printer with no loaded
filament matches no plate and waits with that reason.

{7.2} The scheduler uses the low end of the remaining-weight estimate (spec 4.5.4). When that is less
than the plate needs, it predicts a runout at the matching share of the print, and the wait for a swap
counts as idle time (5.1). After the swap it assumes a full spool. An unknown remaining weight counts as
enough.

{7.3} This uses the same idle model as runout advice (spec 4.5.7). A plate that would run out at 23:47
and wait until 08:00 costs eight hours. How that weighs against priority is a farm setting (SQ10):

- product first (default): the wait for a swap counts as idle time like any other, so a plate that
  fits the spool wins only where the general rule (5.3) says so.
- spool timing first: a plate that runs out when nobody can swap the spool is a last resort, a
  candidate only when nothing else fits.

The two differ only when the wait for a swap is shorter than N. Example with N = 2 hours: wand handles
(1.1) would run out at 07:00, with nobody there until 08:00; mouse shells (2.1) fit the spool and leave
about as much idle time otherwise. Product first keeps the handles, because one hour of waiting is less
than N, and the printer waits an hour for a spool. Spool timing first prints the mice, and the handles
wait for a spool that lasts. Had the handles run out at 23:47, both choices would print the mice: eight
hours of waiting is more than N. A day flagged "avoid runouts" switches spool timing first on for that
day.

{7.4} Spool advice itself ("change it now", "leave it") is a separate output for the round and is not in
the prototype.

## 8. Parts, rounds and demand

{8.1} Same-part rounds (spec 4.3.16) are a tie-break: among candidates with equal priority and equal cost,
the plate whose parts another printer finishes in the same round wins. In the daytime, when someone
clears every finish within the tolerance, most costs are zero, and the tie-break decides often.

{8.2} Surplus (spec 4.3.6) is the next tie-break: a plate of two mouse shells beats a plate of eight when
two are left.

{8.3} Each choice consumes the order's remaining demand at once, so the next printer in the same step
sees what is left (spec 4.3.13: work in progress counts).

{8.4} Balanced kits and part-by-part ordering (spec 4.3.7) are not in the prototype. They fit as one more
ranking key between priority and cost.

## 9. Worked example

{9.1} The farm: eight printers on one inverter that heats four beds at once, each pre-heat ten minutes.
Luna, Mittens, Socks and Tiger have large beds; Ginger, Nala, Pumpkin and Smokey have small ones. Every
printer serves two queues and has orange PLA loaded.

| Queue (priority) | Order (priority) | Plate | Time | Fits |
|---|---|---|---|---|
| Wands (1) | Cat wands (1): 32 handles left | Wand handles x4 | 3 h 15 min | all |
| Toys (2) | Laser mice (1): 48 shells left | Laser mouse shells x8 | 1 h 30 min | all |
| Toys (2) | Scratching posts (2): 4 bases left | Scratching post base | 10 h | large beds |

{9.2} The operator clears all eight printers at 20:00 and stays 20 minutes, comes back from 22:00 to
23:00, and is there from 08:00 to 18:00 the next day. Minimum interval 90 minutes, tolerance 20 minutes,
N = 2 hours. Rounds: 20:00, 22:00 (lasting to 23:00), then 08:00, 09:40, 11:20 and so on.

{9.3} The small printers have two candidates each, the large ones three, so the small ones choose first
and take the four power units at 20:00. The large ones pre-heat at 20:10.

{9.4} Ginger, a small printer:

| Candidate | Ends | Cleared | Idle | Likely next | Next idle | Cost |
|---|---|---|---|---|---|---|
| Wand handles (1.1) | 23:25 | 08:00 | 8 h 35 min | handles at 08:00 | 0 | 8 h 35 min |
| Mouse shells (2.1) | 21:40 | 22:00 | 20 min | handles at 22:00, ends 01:25 | 6 h 35 min | 6 h 55 min |

Mouse shells first save 1 h 40 min, less than N, yet the swap is free: the handles that follow them
end at 01:25 and are still cleared at 08:00, the same round as before, so the higher-priority parts
lose no time (5.3, SQ1). Ginger prints the mouse shells and the handles follow at 22:00. Without the
lookahead the mice would look like a saving of 8 h 15 min; with it the saving is 1 h 40 min, and the
handles still reach the morning round.

{9.5} Luna, a large printer:

| Candidate | Ends | Cleared | Idle | Likely next | Next idle | Cost |
|---|---|---|---|---|---|---|
| Wand handles (1.1) | 23:35 | 08:00 | 8 h 25 min | handles at 08:00 | 0 | 8 h 25 min |
| Mouse shells (2.1) | 21:50 | 22:00 | 10 min | post base 22:10, ends 08:20 | 0 | 10 min |
| Post base (2.2) | 06:20 | 08:00 | 1 h 40 min | handles at 08:00 | 0 | 1 h 40 min |

The walk goes from handles to mouse shells (8 h 15 min saved, more than N) and stays there: the post
base now costs more than the shells. At 22:00 the same rule puts the post base on Luna. The small
printers take the four power units at 22:00, so Luna pre-heats at 22:10 and the post base runs until
08:20. The 48 mouse shells make six plates: four on the small printers, one on Luna and one on
Mittens. Socks and Tiger find no mouse plate left, so their walk goes from handles to the post base
(6 h 45 min saved).

{9.6} Result at 20:00:

| Printers | Pre-heat | Plate | Ends | Cleared | Then |
|---|---|---|---|---|---|
| Ginger, Nala, Pumpkin, Smokey | 20:00 | Laser mouse shells x8 | 21:40 | 22:00 | handles 22:00 to 01:25, cleared 08:00 |
| Luna, Mittens | 20:10 | Laser mouse shells x8 | 21:50 | 22:00 | post bases, pre-heat 22:10, end 08:20 |
| Socks, Tiger | 20:10 | Scratching post base | 06:20 | 08:00 | handles from 08:00 |

{9.7} The test `packages/scheduler/src/decide.test.ts` pins this section and the explanations of 10.2.
Clearing a printer takes no time in this example; with the default clearing duration (4.6) the plates
that follow at 22:00 start up to a few minutes later.

## 10. Explainability

{10.1} Every start decision carries structured reasons: the rule that decided (only option, priority,
idle swap, deadline), the chosen plate with its forecast, the plate likely to follow, the power wait,
and every candidate passed over with why and by how much. The UI and the bots build translated text
from this structure; the prototype has an English formatter for logs and tests.

{10.2} Luna's decision from the worked example, as the formatter writes it:

```text
Luna: Laser mouse shells x8 (Laser mice, priority 2.1), pre-heat at 20:10
ends 21:50, cleared 22:00 (idle 10 min)
then likely Scratching post base until 08:20 (idle 0 min)
waits 10 min for a power slot in Inverter
skipped Wand handles x4 (Cat wands, priority 1.1): would end at 23:35 and idle 8 h 25 min; this choice saves 8 h 15 min
```

And Ginger's, with idle time measured at the clearing round (5.3):

```text
Ginger: Laser mouse shells x8 (Laser mice, priority 2.1), pre-heat at 20:00
ends 21:40, cleared 22:00 (idle 20 min)
then likely Wand handles x4 until 01:25 (idle 6 h 35 min)
skipped Wand handles x4 (Cat wands, priority 1.1): would end at 23:25 and idle 8 h 35 min; this choice saves 1 h 40 min
```

{10.3} A wait has one reason, shown on the printer (spec 4.3.8). The order side ("why has the scratching
post not started") needs the passed-over entries collected per order; that is UI work for later.

## 11. Failure modes

{11.1} ETA drift. Prints end late and miss their round. The loop replans on every event and on the
slow tick, and the round forecast tells the bots (spec 4.3.12). A reserved plate can change until its
pre-heat starts (3.5).

{11.2} The operator does not come, or comes late. Nothing unsafe follows: plates stay on the beds and
nothing starts. Only the quality of the choices suffers. The next run uses the actual clear time.

{11.3} No presence known. Without rounds the scheduler cannot price idle time, and every candidate
costs the same, so priority decides. It always builds at least 48 hours of rounds from the weekly
schedule, and a print that ends beyond them counts idle time until the next time someone is scheduled,
never zero (SQ6). When no presence is known at all, the prototype counts idle time up to 48 hours from
now.

{11.4} A deadline seen too late. The crude forecast spreads work over every fitting printer as if they
were free. In the simulation the scratching posts were flagged only in the evening of the first day,
after a day of wand handles on the large printers, and missed the deadline under every strategy. The
forecast of 5.8 replaces the crude one (SQ8).

{11.5} Thrashing. Without the rule in 3.5, a replan every few minutes could switch a heating printer
between plates.

{11.6} Greedy order. Printers choose one by one, narrowest first. Two printers could do better by
swapping their picks; the prototype does not look for that. The strategy interface (3.7) leaves room
for an optimiser if the simulation shows it matters.

{11.7} Wrong spool estimates. Spoolman tends to over-count usage (spec 4.5.4), so the scheduler predicts
runouts that do not happen. That costs a worse choice now and then, never a failed print: the sensor
still pauses a real runout.

{11.8} Power outside the plan. A manual print heating its bed takes units the plan counted on. The
budget delays our start (spec 4.4.3) and the next run replans.

{11.9} Starvation. A low-priority queue may wait for days behind a large high-priority order. The spec
leaves fair-share out (spec 4.3.10); deadlines are the escape, and the simulation can measure how long
low-priority work waits.

{11.10} Unannounced changes. Someone stays late or leaves early without saying so. Plates still get
cleared by whoever is there, but the plan aims at rounds that do not exist. In the simulation this
costs 17.4 printer-hours over two and a half days (12.6). The scheduler does not guess: a plate cleared
by someone outside their presence is only an event. The printer is ready and the loop decides for it as
usual, and the clear creates no presence and no extra round; the plan takes it as luck (SQ16). A real
check-in stays out of M3 (spec 4.3.11).

{11.11} A forgotten block. After an outage nobody lifts the open block, and the farm stands still while
everything looks fine. The block shows on every screen with its note and who set it. It sends no
reminders (SQ24).

{11.12} A print that runs past the overrun. The plan uses the expected end, and a print that runs long
can still be printing after the window's start plus its overrun. The scheduler never stops it. It warns
when the block is created and shows a large red warning on the dashboard when the expected end moves
past that point (4b.3, SQ25). A safety margin makes this rare (SQ26); the simulation counts such time as
"past overrun h", and with the margin the third scenario has none.

## 12. Prototype and simulation

{12.1} `packages/scheduler` holds pure functions over a simplified model; it reads no clock and has no
dependencies. `roundsFromPresence` builds rounds from everyone's presence and the predicted finishes,
`valuesInForce` gives the round values of the person on shift, `applyPresenceChange` applies an
announced change, `stretchesFor` merges a printer's print blocks into stretches with the strictest
policy, `expandWeekly` turns a weekly window into instants in a time zone, `earliestSlot` finds a power
slot, `decide` runs one step, and `explain` formats a decision. Instants are epoch milliseconds and
durations are seconds. It has 88 tests: the worked example of section 9, the lookahead case, a swap
that would move the higher-priority plate to a later round, both swap strategies (5.3), the runout
policy both ways (7.3), deadlines, filament mismatch, power held outside the scheduler, a printer
without a power source, a night-time runout, the 48-hour horizon, the clearing duration (4.6),
same-part rounds, surplus, rounds and power slots; for rounds, the anchors, rounds formed from
finishes and the values per person of 4.5; for section 4a the union of several operators, each kind
of change, replanning a reservation after a change, the minimum saving to replace a reservation
(3.5), and a locked reservation that stays; for section 4b the cases listed in 4b.13, the margin
inside the overrun (4b.7), the start confirmation, and whom a block is announced to.

{12.2} Left out: the deadline forecast that plays the queue forward (5.8; the prototype still spreads the
remaining work over the printers that fit it), balanced kits, batches opening and closing, stock
reservation, guards, the round forecast, spool advice, plate versions, several filament slots, block
warnings, and notifications (a block only records whom its author chose to tell).

The prototype follows the answers to SQ1, SQ2, SQ4, SQ6, SQ9, SQ10, SQ12, SQ19, SQ26 and SQ29. It
simplifies them in four places:

- It does not know when the last real round was, so a stretch of presence under way counts as starting
  with a round now.
- It reserves plates only for printers that are already cleared, so the clearing duration delays only
  the plate likely to follow. The next visit's use of the shortest time lives in core.
- A plate that waits for a start confirmation is planned as if the confirmation came when the block
  ends. The simulation counts the actual wait as idle time.
- When no presence is known, idle time runs to 48 hours from now; the prototype has no weekly
  schedule of its own and takes presence as given.

{12.3} `node tools/scheduler-sim/sim.ts` replays two synthetic days: the eight printers of the worked
example with spools at different levels, 200 cat wand kits, 400 mouse shells and ten scratching post
bases due at 20:00 on the second day. The operator works 08:00 to 18:00, drops by at 20:00 and 22:00
on the first evening and at 22:00 on the second, and the schedule goes on after the run so the plan
sees 48 hours ahead. Real print times scatter by up to 5% around the estimate, from a seeded
generator. Real print history comes later (spec 8.6).

```text
strategy               idle h  start wait h  prints  rounds  changed  runouts  missed deadlines  power peak
priority only          116.4   1.9           68      15      0        8        Scratching posts  Inverter 4/4
idle rule              108.3   2.2           72      16      0        9        Scratching posts  Inverter 4/4
idle rule + lookahead  109.4   1.9           77      17      0        9        Scratching posts  Inverter 4/4
```

Idle hours are printer-hours spent waiting for a person, out of 384: finished, paused for a spool, or
waiting for a start confirmation. "Changed" counts reservations replaced before their pre-heat began. `--explain` prints every decision of the last run.

{12.4} What the numbers say:

- The idle rule with lookahead saves 7.0 printer-hours (6%) against priority alone and prints nine
  plates more. Without the lookahead the idle rule idles an hour less but prints five plates fewer:
  the lookahead lets mouse shells go first where the handles after them still reach the same round
  (SQ1).
- Rounds follow the finishes, so in the daytime most prints are cleared as they end. Nights dominate
  idle time. The scheduler can only shrink them with long plates, and only if long plates are in
  demand.
- The posts missed their deadline under every strategy, because the forecast flagged them too late
  (11.4).
- No more than four beds heated at once.

{12.5} `tools/scheduler-sim/simulate.test.ts` holds the kind of threshold spec 8.5 asks CI to enforce:
the idle rule with lookahead must idle less and print no less than priority alone, and on the second
scenario a plan that hears changes must idle less than one that does not. On the third, no print may
be sent inside a print block. The settled rules left these thresholds as they were.

{12.6} The second scenario has the same farm and orders and two operators: the morning shift 08:00 to
14:00 and the day shift 13:00 to 21:30, for two and a half days, and the shifts go on after the run.
At 15:00 on Thursday the day shift says it stays until 23:30; at 10:00 on Friday it says it leaves at
18:00; at 17:00 on Friday the morning shift cancels Saturday until noon. People come and go as they
said. The scheduler either hears the changes when they are said or keeps the presence it started with.

```text
strategy                                idle h  start wait h  prints  rounds  rounds by operator             changed
priority only                           182.8   2.5           62      17      Morning shift 6, Day shift 12  0
idle rule + lookahead, deaf to changes  182.6   2.1           63      17      Morning shift 7, Day shift 10  0
idle rule + lookahead, hears changes    165.2   1.9           73      18      Morning shift 8, Day shift 11  0
```

(Runouts, missed deadlines and power peaks are left out here: 8 or 9 runouts, the posts late in every
run, never more than four beds heating.)

{12.7} What the second scenario says:

- Hearing the changes saves 17.4 printer-hours (10%) and ten prints against a plan that ignores them,
  and 17.6 printer-hours against priority alone. The plan that ignores them does hardly better than
  priority alone.
- A round in the overlap counts for both shifts, so rounds by operator add up to more than the rounds.
- No reservation changed. A reservation lives only while a printer waits for power, minutes at a
  time, so a change rarely finds one, and the minimum saving of 3.5 keeps a small gain from replacing
  one. Changes act through the decisions after them, which is why the lock at pre-heat does not get in
  the way, and why the "likely next" plate of busy printers is where an operator would see the effect
  of their change (SQ17).

{12.8} The third scenario is the first farm at home with two print blocks. On the shelf no print starts
from 22:00 to 07:00, with ten minutes of pre-heat before the end and prints starting by themselves;
Luna and Mittens in the cabinet have no such block. On Friday a planned cut from 10:00 to 13:00
covers the farm, with 30 minutes of overrun and no start by itself: the person at the first round
after the cut confirms the reserved starts.

```text
strategy               idle h  start wait h  prints  rounds  changed  blocked h  past overrun h
priority only          44.7    3.4           64      14      0        129.8      0.0
idle rule + lookahead  45.0    2.9           68      16      0        129.8      0.0
```

"Blocked h" is printer-hours cleared or reserved inside a block, which nobody could have used; it is
kept apart from idle time. "Start wait h" is time with a plate reserved and waiting, for power or for a
start planned later. "Past overrun h" is printing inside a block after its overrun. No print was sent
inside a block in either run (the simulation test holds that at zero), the inverter never heated more
than four beds, and the posts missed their deadline as before.

{12.9} What the third scenario says:

- Most of what the first scenario called idle time falls inside the evening block here: idle drops
  from about 110 printer-hours to about 45, and about 130 are blocked.
- The idle rule with lookahead prints four plates more than priority alone and idles 0.3 hours more.
  With most of the night blocked, the cost function has little left to win; this is one of the cases
  the real history should check.
- With the margin of SQ26 no print ran past the 30-minute overrun of the cut. Without it, the 5%
  scatter made prints run about six minutes past it.

## 13. Questions

Every question below is decided. Section 14 holds each answer and what it changes.

{SQ1} Measure the priority delay at the round, not at the print end? Decided: see 14.

{SQ2} Walk down the list, or take the biggest saving? Decided: see 14.

{SQ3} Can the idle rule overrule an order whose deadline is at risk? Decided: see 14.

{SQ4} Which tolerance and interval does the scheduler plan with? Decided: see 14.

{SQ5} In what order do printers choose? Decided: see 14.

{SQ6} How far ahead are rounds known? Decided: see 14.

{SQ7} How deep is the lookahead? Decided: see 14.

{SQ8} How is a deadline forecast? Decided: see 14.

{SQ9} Does clearing duration per printer enter the plan? Decided: see 14.

{SQ10} What do "avoid runouts" days do to the choice? Decided: see 14.

{SQ11} How strong is the same-part preference? Decided: see 14.

{SQ12} Grid or dynamic rounds inside a long stretch? Decided: see 14.

Questions from section 4a, several operators and changes during the day:

{SQ13} Can an operator cover only some places, such as the left rack? Decided: see 14.

{SQ14} Who gets the reminder for a round? Decided: see 14.

{SQ15} Does the minimum interval apply between separate visits of different people? Decided: see 14.

{SQ16} What if someone is there without having said so? Decided: see 14.

{SQ17} Should the "likely next" plate of busy printers be shown? Decided: see 14.

{SQ18} Who may change whose presence? Decided: see 14.

{SQ19} Should a reservation change for a tiny gain? Decided: see 14.

Questions from section 4b, print blocks:

{SQ20} Does a block in force stop a pre-heat already under way? Decided: see 14.

{SQ21} Who may create and lift a block, and who hears about it? Decided: see 14.

{SQ22} Should a block on one printer replace `manual`? Decided: see 14.

{SQ23} Does a finished print on a blocked printer call anyone? Decided: see 14.

{SQ24} Should an open block remind anyone? Decided: see 14.

{SQ25} What happens to a print that runs past the overrun? Decided: see 14.

{SQ26} How much margin inside the overrun? Decided: see 14.

{SQ27} Should the next visit ignore printers that cannot start until a block ends? Decided: see 14.

{SQ28} Is "strictest per field" the right merge? Decided: see 14.

{SQ29} What does "does not start by itself" wait for? Decided: see 14.

{SQ30} Which other policy fields might these cases need? Decided: see 14.

## 14. Owner's answers (2026-10-27)

The owner answered all the questions. Where an answer adds a setting, the draft
should describe both choices with an example, ideally with a timeline picture.

| Question | Answer | What it changes |
|---|---|---|
| SQ1 | Yes: a lower-priority plate going first is free when the higher-priority parts still reach the same round. | Rule 5.3 and the example in 9.4 measure delay at the clearing round. |
| SQ2 | A scheduler setting: walk the candidates step by step, or take the cheapest that saves N against the top one. | New setting, default step by step, where N is set; the prototype gets the second strategy. |
| SQ3 | No: a deadline is a deadline. Only another order at risk can replace one at risk. | None; 5.4 already does this. |
| SQ4 | Rounds use the values of the people on shift; a person without their own values inherits the farm's. No farm/personal switch. | 4.5 and the rounds builder take per-person values through the settings cascade. |
| SQ4a | In an overlap, the person who comes more often wins. | Overlapping rounds use the smallest interval among those present; tolerance comes from the person the round belongs to. |
| SQ5 | Narrowest printer first is fine. | None. |
| SQ6 | Accepted; idle until Monday must not count as zero. | Always build at least 48 hours of rounds; a print ending beyond them idles until the next scheduled person. Fix the prototype. |
| SQ7 | One plate of lookahead, shown as "likely". | None. |
| SQ8 | Accepted, with a "deadline warning lead time" setting for the farm and per order. | Forecast by playing the queue forward; warn that far ahead. |
| SQ9 | Clearing duration per printer (uk: тривалість зняття одного принтера) enters the plan, as a range per person, about 15 seconds to 1.5 minutes. | Spec 12.4l. The next visit uses the shortest time; start planning uses the longest. |
| SQ10 | A setting: product first (a runout wait is idle time) or spool timing first (a plate that runs out when nobody can swap the spool is a last resort). Default product first. | New farm setting; the "avoid runouts" day flag switches the second for one day. |
| SQ11 | Same-part preference as a tie-break only. | None. |
| SQ12 | Dynamic rounds from predicted finishes, never a fixed grid. | Replace the prototype's grid. |
| SQ14 | Remind everyone present and the group chat once, plus an "I'm going" answer. | Spec 12.4h. |
| SQ15 | No minimum interval between separate visits of different people. | None. |
| SQ16 | Rejected: an unannounced clear assumes nobody is on site. | The clear is only an event; no presence or extra round is created. |
| BL1 | Optional cooling time before clearing. | Spec 12.4g. |
| SQ13 | Not in M3. A later update may spread locations over several rooms. | None now; everyone present clears every printer of the location. |
| SQ17 | Yes: show the "likely next" plate of busy printers, never locked. | Overview and round announcements (spec 4.3.5). |
| SQ18 | Everyone changes their own presence. A separate permission, held only by admins by default, changes anyone's. | New permission; "nobody tomorrow" for a whole location needs it. |
| SQ19 | A setting, default 15 minutes, on the same levels as N. A deadline or a presence change as the reason bypasses it. | New setting "minimum saving to replace a reservation". |
| SQ20 | Yes: a block in force stops a pre-heat that has not sent its print, unless the block allows pre-heat at that moment. | None; 4b.3 already does this. |
| SQ21 | A permission of its own, held only by admins by default, for creating, changing and lifting any block, with no limit on its length. Weekly blocks use it too, not `settings.manage`. A built-in "manager" role stays out until there are more permissions to sort. Notifications: nobody by default; the author picks the recipients (on shift during the window, everyone at the location, admins, chosen people) and the farm's group chat, on create, change and lift. The clearing hold gets the same choice. | New permission; 4b.1 drops the `settings.manage` rule for weekly blocks. |
| SQ22 | A block complements `manual`. | None; 4b.11 already says so. |
| SQ23 | A setting: whether a finished print on a blocked printer counts toward calling people. Default no, and until the block ends the visit lists such printers as blocked. | New farm setting; next-visit planner (4b.12). |
| SQ24 | No reminders for open blocks. | None. |
| SQ25 | The scheduler never stops a print. Creating a block warns at once which running prints will not finish before it, with choices: drop some parts or speed the print up. A predicted overrun shows a large red warning on the dashboard. | Warning at creation, dashboard banner, hints only. The print speed control goes to the backlog. |
| SQ26 | Accepted: at least 5% of the plate's duration and at least 10 minutes before the window's start plus its overrun; a farm setting. | New farm setting. |
| SQ27 | The planner predicts the idle time after the block if nobody can clear the printer at its end. If that idle is above the allowed amount, the printer is cleared before the block so it starts by itself after. Otherwise nobody is called early. | 4b.12 and the next-visit planner use the general idle rule. |
| SQ28 | Accepted: the strictest value per field, no loosening by a narrower level. | None. |
| SQ29 | Rejected: without auto-start, a start needs an explicit confirmation, never a round. The confirmation is a button in the UI or the bots, or a G-code file or macro on the printer. | 4b.2, 4b.3, 4b.7 and 4b.9 lose the "first round after" start; a start-confirmation action is added. |
| SQ30 | No new policy fields. A warning before a window is a dashboard announcement, not a notification. Printers waiting for a start confirmation count in the next-visit rule. | None beyond SQ29. |

The answers for SQ4, SQ10, SQ21 and SQ23 were refined on 28 October.

No question from this section is open.
