# plastic-barrel: review of the scheduler's rounds

A design review, 5 November 2026. No code changes come with it. It looks at the scheduler's notion
of a "round" (scheduler design `2026-10-28-scheduler-design.md`, "the scheduler spec" below, section
4; main spec `2026-10-25-farm-manager-design.md`, 2.1.8, 3.12, 4.3.4), at what the owner saw on the
farm page, and proposes a corrected model. Section 8 lists the decisions the owner has to take; their
answers are written in as they come.

## 1. What the owner saw, reproduced

On 5 November 2026, in the preview, the farm page showed a "Next visit" header of 17:01 and, beside
it, a "Next round" card that first said 14:45, "no printer is ready for it yet", and later 16:19. The
nearest print ended at about 16:15. The round card is hidden since #122; the forecast behind it is
unchanged.

The development database gives the inputs, in the farm's local time:

| Input | Value |
|---|---|
| The owner's weekly schedule | Monday to Friday 08:00 to 17:00 |
| Announced change that day | `stay_until` 17:00, a no-op against the schedule |
| The location's staffed hours (4.1a) | Monday to Friday 08:00 to 20:00, weekends 10:00 to 18:00 |
| Last visit at the location | 14:15 |
| Minimum interval, tolerance (farm values, no personal override) | 30 minutes, 45 minutes |
| Idle allowance | 0 |

The merged presence of that day runs from 08:00 to 20:00, not to 17:00: the staffed hours say that
"someone" is there until 20:00, and a person's schedule only adds to them (4.1a). So the model believed
the farm was staffed until 20:00. The owner confirmed the hours are real (Q0 in section 8): the
17:01 print was cleared by whoever those hours stand for, and there was no miss that day. The
proposal below does not depend on it.

The numbers themselves follow from the rules as built, `roundsFor` in
`packages/core/src/scheduler/rounds.ts`:

- 14:45 is the last visit plus the minimum interval. A stretch under way whose last visit lies inside
  it gets its first round at `max(now, lastVisit + interval)` (plan hole H24). Nothing was ready by
  its latest time, 15:30, so the round was empty. The forecast lists empty rounds on purpose
  ("rounds are when people come", `forecast.ts`), and the card shows the first round of each location
  whatever it holds. The bot already skips rounds with no printers.
- Once 14:45 had passed, the first round sat at "now" and stayed empty until 15:34, and the print
  that cooled at 16:19 opened the round after it at its own ready time. That round is the 16:19 the
  owner saw (which entry the card picked at that moment is a detail of the card). It is the ready
  time of the first printer of the next group, which the card presented as a time to come.
- 17:01 is the next visit's can-go time (spec 2.1.8): a second printer must have become ready at
  about 17:01, within the 45-minute tolerance after 16:19, so the visit waits for it. With the same
  tolerance the round forecast puts the two printers in one round, at 16:19, and clears the second at
  17:01.

So on that afternoon the two models agreed on the facts and disagreed on the screen. Both grouped the
same two finishes into one visit. The round card named the opening of the group, the visit header
named its close. They always differ by up to the tolerance, even when they describe the same trip.

## 2. What a round is, in the spec and in the code

The scheduler spec defines rounds in 4.3 to 4.7; `roundsFor` builds them. Stripped to what the
code does:

1. Everyone's presence at a location is merged into stretches (4.3).
2. Each stretch gets a round at its start and one at its end (4.3, the anchors of main spec 4.3.4).
   A stretch under way gets its first round at `max(now, lastVisit + interval)` instead of at its
   start (H24).
3. Between the anchors, rounds follow the predicted finishes: a finish within the tolerance after a
   round joins it; a later finish opens a round at its own time, but no earlier than the minimum
   interval after the round before. A stretch shorter than the interval is one round (4.3, SQ12).
4. A print is cleared at `max(round.at, readyAt)` of the first round whose latest time reaches it
   (`clearAt`). A finish after the stretch's end waits for the next stretch's first round; after the
   last known round it idles until the 48-hour horizon (4.7, SQ6).
5. Each round lists the people present when it begins and takes their values (4.6, 4.9).

What the rounds are used for:

| Use | Where |
|---|---|
| The idle cost of a candidate: the wait from its ready time to its clear time (6.1) | `decide.ts` `run` |
| The free swap: a lower-priority plate goes first when the higher-priority parts reach the same round (6.4, SQ1) | `decide.ts` `free` |
| The same-part tie-break: parts another printer finishes in the same round (9.1) | `decide.ts` `option` |
| The walk: the k-th printer of a round is free k longest clearing times after its clear time (4.13) | `rounds.ts` `walk`, `decide.ts` `walkDelayMs` |
| When a paused print gets its spool (H13) | `decide.ts` `busyEnd` |
| The round forecast for the overview and the bot (2.3) | `forecast.ts`, `GET /api/rounds`, `NextRound.tsx`, `ext-telegram/src/rounds.ts` |
| Who is reminded (4.9) | `forecast.ts` `userIds` |

What a round contributes to the cost, inside a stretch, is small. A print that ends while someone is
there is cleared at its own end: the round that takes it opens at that end, or the print joins the
round before within the tolerance, and `clearAt` returns the print's own ready time either way. The
only waits inside a stretch are the gap after a round up to the minimum interval, and the gap after
the last visit up to the interval (H24). Both are at most one interval, 30 minutes on the owner's
farm, far below the swap threshold N of two hours. The cost that changes a decision arises at the
stretch boundaries: a print that ends after the person leaves waits for the next stretch.

## 3. The starting points, checked

The coordinating session offered three readings to test. Each is checked against the spec and the
code.

**"Rounds are made whether or not anything needs a person."** True for the two anchors of every
stretch and for the H24 round, and the forecast lists them. The spec never says an empty round is a
visit, and the bot filters them out, but the farm page did not, and `decide` treats them as moments
a person comes. Two of the three carry real information: the stretch's start is when overnight prints
get cleared, and its end is the last moment a print can end and still be cleared that day. Those are
boundaries of availability, and the model needs them. The H24 round is the one with no content at all:
the last visit plus the interval, with nothing to clear, is not when anyone comes. It is a lower bound
on when the next visit may be called, written down as a visit.

**"Inside a stretch the model is a window with a rate limit, not discrete rounds; rounds are a derived
artefact; the scheduler picks plates to end at rounds while rounds follow finishes, which looks
circular."** The first half is right: section 2 shows that inside a stretch a round's only effect on
the clear time is the interval gap. The grouping into rounds matters for the other uses (the walk, the
same-part tie-break, the free swap, the reminder) and nowhere else. The circularity is not there,
though. `run` rebuilds the rounds for every candidate from the other printers' finishes plus the
candidate's own ready time (`roundsWith(context, locationId, extra)`), in one pass; there is no
iteration and no fixed point to find. The finding under that suspicion is different and worse: a
candidate's own finish can open its own round, so inside a stretch nearly every end time costs zero
and the scheduler is indifferent between ending at 10:00 and at 10:40. The rounds give it no reason to
make printers finish together, which is the one thing operators do by hand today (1.2). The same-part
tie-break is the only pull in that direction, and it is a tie-break on equal cost.

**"There are two models of the same thing, kept apart on purpose, which disagree on screen and
neither says the useful thing."** True, and the owner's afternoon is the proof. The next visit
(`packages/core/src/visit.ts`, `nextVisits`) and the rounds (`roundsFor`) group the same ready times
with the same tolerance and the same interval (D2) and come out with different times and different
idle counts:

| Question | Next visit | Rounds |
|---|---|---|
| When is the group's time? | When the last printer of the group is ready, less a shortest clearing time for each earlier one: the person is called once (2.1.8) | When the first printer is ready: the round opens at the first finish |
| What does the first printer of the group wait? | Up to the tolerance, until the person is called | Nothing: it is cleared at its own end |
| What does the minimum interval do? | Moves the should-go time only; anyone may go earlier | Delays the clearing: a print in the gap waits for the next round |
| Does it know when people are there? | No, by design (4.12) | Yes, from presence |
| Does it know the idle allowance? | Yes | No, although 12.2 lists it among the round values |
| Does it know the clearing hold? | Yes | Only as a flag on the route |

The scheduler therefore counts the first printer of a group as idle for zero minutes while the person
is told to come 42 minutes later, and the visit calls someone for a print that ends after they leave.
The useful sentence, "Luna ends at 17:01, a minute after you leave, and stands until 08:00", can be
said by neither: the visit does not know about 17:00, and the rounds would file Luna under tomorrow's
08:00 round without saying why.

## 4. Where the design went wrong

**F1. The anchors became rounds.** The design interview settled (`docs/design/decisions-log.md`, Q6)
that rounds are dynamic, with "the location's opening/closing times for the given day" as "anchors
(first and last round of the day)". The anchor was shorthand for "a stretch bounds its rounds". Draft
4.2 and scheduler spec 4.3 wrote it as "the first round of a stretch is at its start and the last at
its end", and the code makes rounds there. The prototype did not know the last real round and
"counts a stretch under way as starting with a round now" (draft 12.2); H24 moved that round to the
last visit plus the interval. Each step kept a round that nobody needs.

**F2. Two models for one trip.** The requirement in the interview is one sentence: operators "need to
know roughly when to come, and ideally clear all ready printers in one visit". That is the next visit
of 2.1.8, built and in use. The scheduler spec added "the round forecast" (2.3) as a second output
with its own grouping, and 4.12 declared the two to answer different questions. They answer the same
question with different arithmetic, and the farm page showed both.

**F3. One setting, two meanings.** D2 made rounds reuse the next-visit tolerance and interval. In the
next visit the tolerance is how long the first printer may wait for company and the interval is how
often a person wants to be called. In the rounds the tolerance is a grouping width that costs nothing
and the interval is a clearing delay. A person who sets "call me at most once an hour" changes what
the farm prints (4.6), which is right, but through a different mechanism than the one that calls
them.

**F4. The idle allowance never reached the rounds.** 12.2 names it as a round value; `RoundValues` has
no field for it. The farm's default is 0, so nothing was seen.

**F5. The round's time is its opening.** `Round.at` is when the first printer is ready; the visit's
time is when the last is. Showing both on one page guarantees a visible disagreement of up to the
tolerance.

**F6. The forecast lists empty rounds and the card showed the first one.** `roundForecast` keeps
rounds with no printers "since rounds are when people come"; `NextRound.tsx` shows `rounds[0]`. The
bot already filters on `printers.length > 0`. The card and the bot disagreed about what a round is.

**F7. The next visit ignores presence.** Spec 4.12 keeps it that way on purpose. Its recipients
already follow presence (Task 3.4: reminders go to the people on shift), its plan does not. It can
call someone who has left, and it cannot warn about a print that misses a departure by minutes.

None of these is a bug in `roundsFor`; the tests pass and the code does what 4.3 to 4.7 say. The
notion was wrong, or rather doubled: the scheduler needs a function from a ready time to a clear time,
people need a list of trips, and "round" tried to be both.

## 5. The proposal: planned visits

One model, called a visit (uk: обхід), for the scheduler and for people. The word "round" and the
Ukrainian «раунд» leave the specs, the code and the UI.

### 5.1 Inputs

- Presence windows: the merged stretches of everyone's presence at a location, as 4.1 to 4.3 build
  them today (people, staffed hours, announced changes). A window says when someone can clear.
- Ready times: when each printer needs a person, as the next visit counts them today (a plate that
  cooled, a paused print, a check), plus the predicted ready times of busy and reserved printers and,
  for the scheduler, the candidate's own.
- The values in force: tolerance, minimum interval, idle allowance and the two clearing times of the
  people present (4.6, `valuesInForce`, unchanged), the last visit at the location, the clearing hold.

### 5.2 Rules

1. **A visit exists only when something is ready.** It opens at the first ready time not yet taken,
   or at the start of the window when that ready time lies before it (the arrival that clears the
   overnight prints). It takes every ready time within the tolerance after its opening that lies
   inside the same window. The window's end cuts the tolerance (4.4 stays).
2. **A visit's time is when the person is called**, computed as 2.1.8 does: the last ready time of
   the group, earlier by the shortest clearing time for each printer ready before it, never before
   the opening, never before the last visit plus the minimum interval, and never before the planned
   visit before it plus the interval. The interval therefore moves visits later, as it moves the
   should-go time today, and no empty visit is ever made for it. H24's effect stays (a print ready at
   14:20 after a visit at 14:15 is cleared at 14:45); H24's round goes.
3. **A printer is cleared at the visit's time plus its place in the walk**, the longest clearing time
   per printer before it (4.13, `walk`, unchanged). The first printer of a group waits for the group;
   that wait is idle time.
4. **A print ready after the last visit a window can hold** waits for the first visit of the next
   window. After the horizon it idles until the horizon (4.7, SQ6, unchanged). A location without
   presence data has no visits, and every candidate costs the same (4.1a, unchanged).
5. **The window's end is a boundary, not a visit.** It is where rule 1 cuts, and where the near-miss
   warning of 5.4 looks.
6. **Values, people, overlaps**: each visit takes the values and lists the people present at its time
   (4.6, 4.9, SQ4, SQ4a, SQ15, unchanged). An announced drop-in is a window; it makes a visit only
   when something is ready in it.
7. **The idle allowance** stays a rule about calling people, not about clearing: the scheduler plans
   with an allowance of 0 (section 8, Q3 asks).

### 5.3 What the scheduler reads from it

- The idle cost of a candidate (6.1): its clear time less its ready time, as rule 3 gives it, less
  blocked time (5.5). The spool-swap wait (H13) and the paused print's resume use the same function.
- The free swap (6.4, SQ1): "reaches the same round" becomes "is taken by the same visit". Inside a
  window that means a delay of at most the tolerance; across a night it means the same morning visit,
  as in Ginger's example.
- The same-part tie-break (9.1): "the same visit".
- The deadline replay (6.8, H16): the same function; nothing else changes.

### 5.4 What people see

- The farm page keeps one card per location, "Next visit", with the two times of 2.1.8, the printers
  in walk order with their ready times, the people on shift, the "then likely" lines of Task 7.7, and
  the visit after it (`VisitPlan.after` exists already). No second card.
- A near-miss warning on that card and in the bot: when a print becomes ready within the tolerance
  after a window's end, "Luna is ready at 17:01, a minute after the farm empties; staying until 17:05
  saves 15 h". The scheduler already avoids such ends when it chooses; the warning covers prints that
  drift and plates started by hand.
- The bot's round announcements (Task 3.5) become announcements of planned visits, over the same
  forecast; the visit reminder at the should-go time (4.8.6) stays as it is. Both describe one object.
- Whose values the card uses: the people on shift, as the scheduler plans. When the viewer's own
  tolerance, interval or allowance would call them at another time, one line says so ("with your
  settings: 16:50"). Today's hint "your visit, on the left, may come a little earlier" goes.

### 5.5 What stays

Everything in the scheduler spec outside section 4 and 2.3 keeps its meaning: the decision loop, the
rule of section 6 with N, the lookahead, blocks, power, spools, allocation, explanations, settings.
The visit values D2 stay one pair of settings, now with one meaning. The permissions stay.

## 6. The proposal tested

### 6.1 The worked example of scheduler spec section 10

Presence 20:00 to 20:20, 22:00 to 23:00, 08:00 onwards; tolerance 20 minutes, interval 90, clearing
time 0 as the example assumes.

| Candidate | Ready | Visit | Idle | As in the spec |
|---|---|---|---|---|
| Mouse shells on a small printer, end 21:40 | 21:40, outside a window | opens at the window's start, 22:00 | 20 min | 10.4: 20 min |
| Mouse shells on Luna, end 21:50 | 21:50 | 22:00 | 10 min | 10.5: 10 min |
| Wand handles on Ginger, end 23:25 | after the 23:00 cut | 08:00 | 8 h 35 min | 10.4: 8 h 35 min |
| Handles after the shells on Ginger, end 01:25 | 01:25 | 08:00, the same visit as the handles now | free swap | 10.4: free |
| Post base on Luna, end 06:20 | 06:20 | 08:00 | 1 h 40 min | 10.5: 1 h 40 min |

Presence changes of 10.7: "I'll stay until 23:45" extends the window; the handles ready at 23:35
open a visit at 23:35 (the last visit at 20:00 plus 90 minutes is long past) and idle 0, as the spec
table says. "I'm leaving at 21:00" cuts the window; the shells at 21:50 fall to 08:00 and the post base
wins, as the spec says. Blocks (10.8) are untouched. Every number of section 10 survives.

### 6.2 The three-people example of 4.8

Morning shift 08:00 to 14:00, day shift 13:00 to 21:30, drop-ins 20:00 to 20:20 and 22:00 to
22:20. Finishes at 10:00, 13:30 and 21:50. Today: rounds at 08:00, 10:00, 13:30, 21:30 and 22:00,
the 21:50 print cleared at 22:00. Proposed: visits at 10:00 (morning shift), 13:30 (both) and 22:00
(the drop-in, taking the 21:50 print). No visit at 08:00 or 21:30, since nothing is ready then; the
21:50 print is still cleared at 22:00. The example loses the two anchors and keeps every clear time.

### 6.3 The owner's afternoon

Ready times 16:19 and 17:01, last visit 14:15, interval 30, tolerance 45, shortest clearing time
15 seconds.

With the staffed hours as they are in the database (to 20:00): one visit opens at 16:19, takes
17:01, and is called at 17:00:45. The card shows "Next visit 17:01: Mittens (ready 16:19), Luna
(17:01)"; neither 14:45 nor 16:19 appears as a time to come. The scheduler counts Mittens as idle for 42 minutes
and Luna for the walk only. Had a plate been chosen for Mittens that morning, a plate ending at 17:00
would have cost less than one ending at 16:19; the engine is now pulled toward finishing together.

With the owner's schedule alone (to 17:00): the visit opens at 16:19 and may take ready times up to
17:00; Luna at 17:01 is out. The card shows "Next visit 16:19: Mittens", then "Friday 08:00: Luna",
and the near-miss line "Luna is ready at 17:01, a minute after you leave; staying until 17:05 saves
15 h". The scheduler counts Luna's 14 h 59 min and would not have chosen that plate at that time.

### 6.4 A night at the cattery

Tiger prints a scratching post base that ends at 06:20; Socks a plate of laser mouse shells that
ends at 07:50; the morning shift comes at 08:00 with a tolerance of 20 minutes and clears one printer
in 1.5 minutes at most. One visit opens at 08:00 (both ready times lie before the window), is called
at 08:00, and clears Tiger at 08:01:30 and Socks at 08:03:00. Tiger idles 1 h 41 min 30 s, Socks
13 minutes; the walk order on the card is Tiger, Socks. Identical to today's 08:00 round, without
calling it one when the night produced nothing.

## 7. What changes, with a rough size

### 7.1 Specs and ADR

- Scheduler spec: 2.3 (the forecast is the planned visits), section 4 rewritten around 5.2 (4.3,
  4.4, 4.5 merge into the visit rules; 4.7, 4.9, 4.13 keep their content with "visit" for "round";
  4.12 goes), 6.1, 6.4, 9.1 ("the same visit"), 8.4, 12.2 (the allowance's role made explicit),
  16.1, and the word throughout. Section 10's numbers stay.
- Main spec: 2.1.8 (presence, the near-miss warning, what the visit finds), 3.12 (the definition of
  "round" becomes "planned visit"), 4.3.4, 4.3.12 ("bots announce planned visits"), 4.8.6 (one plan
  behind reminders and announcements).
- A new ADR, since 4.3 and H24 are owner-settled decisions (SQ12, D2, D8): ADR 0017,
  `docs/adr/0017-planned-visits-replace-rounds.md`, drafted with this review after the owner's
  answers accepted by the owner on 5 November 2026 with the plan `docs/superpowers/plans/done/2026-11-05-planned-visits.md`.
- `docs/design/m3/README.md` item 3 (the words) and item 5 (the card).

About half a day of an agent session.

### 7.2 The plan

- Phase 3 is built; a short plan of its own, "planned visits", replaces its model (below). The M3 plan
  gets an amendment pointing to it.
- Task 3.5 (bot announcements) and Task 7.3 (`SchedulerLoop.forecast()`) read the new forecast.
- Task 7.7 no longer brings the round card back; it extends `NextVisit` with the walk list, the
  "then likely" lines, the visit after, and the near-miss warning.

### 7.3 Code

| Piece | Change | Size |
|---|---|---|
| `packages/core/src/visit.ts` | `nextVisits` becomes a thin wrapper over a pure planner `planVisits(ready, windows, values, lastVisitAt, now, options)` that takes ready times instead of printer views and knows presence windows; the grouping, arrival, interval, allowance, hold and block rules it has today move into it | ~200 lines, tests moved |
| `packages/core/src/scheduler/rounds.ts` | `roundsFor` and `clearAt` go; `valuesInForce` and `walk` stay; a `visitsFor(input)` builds the planner's inputs from `SchedulerInput`; `Round` becomes `PlannedVisit` in `model.ts` | ~150 lines, `rounds.test.ts` rewritten (23 tests, most keep their names) |
| `packages/core/src/scheduler/decide.ts` | `roundsWith`, `run`, `free`, `walkDelayMs`, `option`, `busyEnd`, the measurement's `sameRound` read the planner; the cost of the first printer of a group changes | ~120 lines touched; the fixture tests of section 10 keep their numbers |
| `packages/core/src/scheduler/forecast.ts` | `roundForecast` becomes `visitForecast`: the planned visits per location with their walks, no empty entries; the deadline replay changes its calls only | ~60 lines |
| `packages/core/src/scheduler/candidates.ts`, `explain.ts` | no logic; explanation words ("cleared at the 22:00 visit") | small |
| `packages/api` | `GET /api/rounds` becomes `GET /api/visits/forecast` (or the same path with the new shape), the `rounds` stream message, `scheduler-input.ts`, `pnpm api:generate` | ~100 lines |
| `packages/web` | `features/rounds` folds into `features/farm/NextVisit.tsx`; the walk list, "then likely", the visit after, the near-miss line; the i18n catalogs lose «раунд» | a mockup through the design process, then ~300 lines |
| `packages/ext-telegram` | `rounds.ts` announces planned visits; `messages.ts` words | ~60 lines |

Four to six pull requests: specs and ADR first; core planner and engine; API and stream; web card;
bot. The plan `docs/superpowers/plans/done/2026-11-05-planned-visits.md` sizes it at about 4 % of the
weekly limit, about three hours of agent work (a first draft of this paragraph said "a week", an
overestimate by an order of magnitude against the farm's build calibration). The engine's change is
the risky one; the simulation (Task 5.11) and the fixture tests guard it.

## 8. Open decisions

Numbered as they are put to the owner. Each has a recommendation; the answer is written under it.

**Q0. The staffed hours.** The preview's location has staffed hours Monday to Friday 08:00 to 20:00
and weekends 10:00 to 18:00. Are they real, or left over from building the schedule screens? If real,
the model was right to count someone there until 20:00 on 5 November. If not, they should go, and
the owner's schedule alone describes the farm.

Answer (owner, 5 November 2026): real. Someone is there until 20:00, often longer; the hours are
approximate but true, and the model takes them as the truth. So on 5 November the 17:01 print was
taken by whoever the staffed hours stand for, and the model was right to count it cleared then. What
remained wrong is the screen: a round at 14:45 with nothing to clear, a round named by its first
printer's ready time, and a visit that counted only what its viewer's schedule could not see.

**Q1. One model: planned visits replace rounds.** Recommended: yes, as section 5 describes. The
alternative is to keep rounds and only hide the empty ones, which leaves F2, F3, F5 and F7 in place.

Answer (owner, 5 November 2026): yes, one model. Planned visits replace rounds.

**Q2. The cost of the first printer of a group.** Recommended: the visit's time is when the person is
called, so the first printer waits up to the tolerance and that wait is idle time (rule 3). The
alternative keeps today's count, zero for every print that ends while someone is there, which is
false whenever the person comes once for several printers.

Answer (owner, 5 November 2026): yes. The first printer's wait for the group is idle time, so the
engine prefers plates that finish together.

**Q3. The idle allowance in the scheduler's cost.** Recommended: the scheduler plans with an
allowance of 0, so a lone finish is still cleared at a visit of its own. The allowance says "do not
call me for one printer"; a scheduler that planned around it would plan on printers standing idle,
and a print nobody is called for has no clear time the engine could count without guessing. The
alternative counts it and clears such a print at the next called visit or the window's end,
whichever comes first.

Answer (owner, 5 November 2026): the scheduler plans with an allowance of 0. The alternative goes
to the backlog, to be tried on the farm's history through the simulation (Task 7.9) before anything
is decided; the planner takes the allowance as a parameter so that the trial needs no new interface.

**Q4. Presence in the personal next visit.** Recommended: the visit knows the windows and warns about
near misses (5.4), and never drops a printer or moves the time because of them; the person decides.
The alternative keeps 4.12 and the visit blind to presence.

Answer (owner, 5 November 2026): yes. The visit knows the presence windows and warns about a print
that becomes ready shortly after the farm empties, with what staying would save; it never drops the
printer or moves the time on its own.

**Q5. The farm page.** Recommended: one "Next visit" card per location, with the walk list, the "then
likely" lines, the visit after, the near-miss line, and the one-line note when the viewer's own values
would call them at another time. Task 7.7 extends `NextVisit` instead of restoring `NextRounds`.

Answer (owner, 5 November 2026): yes. One card per location, the values of the people on shift, a
one-line note for the viewer's own values; the round card does not come back.

**Q6. The bot.** Recommended: keep two messages over one plan, the announcement of planned visits
edited in place and the call at the should-go time; merging them into one message that turns from
a notice into a call is backlog.

Answer (owner, 5 November 2026): yes. Two messages over one plan; merging them is backlog.

**Q7. When.** Recommended: before Phase 7, as a plan of its own, since Tasks 7.3 and 7.7 build on the
forecast. The alternative builds Phase 7 on rounds and migrates later, which touches the loop and the
card twice.

Answer (owner, 5 November 2026): before Phase 7, as a plan of its own. The core planner does not
depend on M2b and may be built beside it; the API, the card and the bot follow.
